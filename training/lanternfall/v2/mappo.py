"""MAPPO for the Shade team (Yu et al., 2022, "The Surprising Effectiveness of PPO in Cooperative
Multi-Agent Games"), on top of shade_env.ShadeTeamEnv.

* **Actor:** one PolicyNet (model.py) with 5 actions, shared by every Shade. Each Shade acts from its own
  local observation only, so the same weights run per Shade in the browser (decentralised execution).
* **Critic:** `critic="central"` is MAPPO: a separate CriticNet reads the global state (whole map,
  shade_env.global_state), seen only during training. `critic="local"` is the ablation without
  centralised information: the team value is the mean of the actor's own value head over the active
  Shades' local observations (an IPPO-style decentralised critic with a shared team reward).
* **Credit:** the team shares one reward, so every active Shade at a decision gets the team's GAE
  advantage. The policy loss is averaged over active (Shade, decision) samples; inactive slots (not
  spawned yet, or sated) contribute nothing.
* Everything else follows ppo.py (CleanRL-style PPO, SAME_STEP autoreset, linear LR anneal).

Validation every `eval_every` decisions on `eval_nights` validation maps against the *train* Keeper
population (the held-out population is used only in the final test). Shade actions are sampled from
the policy (pre-registered: a deterministic swarm moves identical Shades identically), with a
per-night seeded generator, so validation is deterministic. best.json maximises mean Shade reward.
"""

from __future__ import annotations

import csv
import dataclasses
import functools
import time
from collections import deque
from dataclasses import dataclass
from pathlib import Path
from typing import Deque, Dict, List, Optional, Tuple

import gymnasium as gym
import numpy as np
import torch
from gymnasium.vector import AsyncVectorEnv, AutoresetMode, SyncVectorEnv
from torch import nn

from .model import PolicyNet, export_weights, load_weights
from .obs import OBS_DIM
from .ppo import _write_json, compute_gae
from .shade_env import (
    NIGHT_METRICS, POPULATIONS, SHADE_ACTIONS, STATE_CH, STATE_EXTRA, ShadeNight, ShadeTeamEnv, max_shades,
    play_night, split_obs, state_dim,
)
from .sim import SPEC

VAL_EPS_CYCLE = (0, 20, 40)
SAMPLE_SEED_SALT = 7_000_003  # validation / evaluation sampling generator: manual_seed(map_seed * salt % 2**31)


def sample_seed(map_seed: int) -> int:
    return (map_seed * SAMPLE_SEED_SALT + 17) % (2 ** 31)


class CriticNet(nn.Module):
    """V(global state) for districts=1: 16x24x24 planes -> 3 convs (16, 32 s2, 32 s2) -> 6x6x32 + 4 -> 256 -> 1."""

    def __init__(self, districts: int = 1) -> None:
        super().__init__()
        assert districts == 1, "CriticNet is sized for one district"
        self.side = 24 * districts
        g = float(np.sqrt(2.0))

        def init(layer, gain):
            nn.init.orthogonal_(layer.weight, gain)
            nn.init.zeros_(layer.bias)
            return layer

        self.c1 = init(nn.Conv2d(STATE_CH, 16, 3, padding=1), g)
        self.c2 = init(nn.Conv2d(16, 32, 3, stride=2, padding=1), g)
        self.c3 = init(nn.Conv2d(32, 32, 3, stride=2, padding=1), g)
        self.fc = init(nn.Linear(32 * 6 * 6 + STATE_EXTRA, 256), g)
        self.v = init(nn.Linear(256, 1), 1.0)

    def forward(self, state: torch.Tensor) -> torch.Tensor:
        b, s = state.shape[0], self.side
        planes = state[:, :STATE_CH * s * s].reshape(b, STATE_CH, s, s)
        h = torch.relu(self.c1(planes))
        h = torch.relu(self.c2(h))
        h = torch.relu(self.c3(h))
        h = torch.cat([h.reshape(b, -1), state[:, STATE_CH * s * s:]], dim=1)
        return self.v(torch.relu(self.fc(h))).squeeze(-1)


@dataclass
class MAPPOConfig:
    seed: int = 1
    critic: str = "central"  # "central" (MAPPO) or "local" (ablation)
    total_steps: int = 1_000_000  # team decisions summed over envs
    num_envs: int = 12
    num_steps: int = 128  # decisions per env per update
    gamma: float = 0.99  # per decision (one decision spans >= 2 ticks)
    gae_lambda: float = 0.95
    lr: float = 3e-4
    anneal_lr: bool = True
    update_epochs: int = 4
    num_minibatches: int = 4
    clip: float = 0.2
    ent_coef: float = 0.01
    vf_coef: float = 0.5
    max_grad_norm: float = 0.5
    reward_scale: float = 1.0
    districts: int = 1
    keeper_eps_range: Tuple[int, int] = (0, 40)
    population: str = "train"
    torch_threads: int = 4
    eval_every: int = 200_000
    eval_nights: int = 27
    async_envs: bool = True
    stats_window: int = 32
    init_weights: Optional[str] = None  # warm start: exported Shade actor (e.g. behaviour cloning, bc_shades.py)
    value_warmup_updates: int = 0  # first updates train only the critic (central) or value head (local)

    @property
    def batch_size(self) -> int:
        return self.num_envs * self.num_steps

    @property
    def minibatch_size(self) -> int:
        return self.batch_size // self.num_minibatches

    @property
    def num_updates(self) -> int:
        return max(1, self.total_steps // self.batch_size)


def make_env(population: str, districts: int, keeper_eps_range: Tuple[int, int]) -> gym.Env:
    return ShadeTeamEnv(population, districts, tuple(keeper_eps_range))


class NetShades:
    """A trained Shade actor as a ShadeNight controller: one batched forward over the active Shades,
    actions sampled with a generator seeded from the map seed (or argmax when greedy)."""

    def __init__(self, net: PolicyNet, map_seed: int, greedy: bool = False) -> None:
        self.net = net
        self.greedy = greedy
        self.gen = torch.Generator().manual_seed(sample_seed(map_seed))

    @torch.no_grad()
    def __call__(self, night: ShadeNight) -> List[int]:
        obs, act = night.shade_obs()
        out = [0] * night.k
        idx = np.flatnonzero(act)
        logits, _ = self.net(torch.from_numpy(obs[idx]))
        if self.greedy:
            a = logits.argmax(dim=1)
        else:
            a = torch.multinomial(torch.softmax(logits, dim=1), 1, generator=self.gen)[:, 0]
        for j, x in zip(idx, a.tolist()):
            out[int(j)] = int(x)
        return out


def validation_plan(n: int) -> List[Tuple[int, str, int]]:
    """(map_seed, member name, keeper eps) for n validation nights: members cycle fastest, then eps."""
    lo, hi = SPEC["seeds"]["validation"]
    members = POPULATIONS["train"]
    assert n <= hi - lo + 1
    return [(lo + j, members[j % len(members)].name, VAL_EPS_CYCLE[(j // len(members)) % len(VAL_EPS_CYCLE)])
            for j in range(n)]


def validate(net: PolicyNet, n: int, districts: int = 1) -> Dict[str, float]:
    members = {m.name: m for m in POPULATIONS["train"]}
    was = net.training
    net.eval()
    try:
        rows = [play_night(NetShades(net, s), s, members[name], eps, districts) for s, name, eps in validation_plan(n)]
    finally:
        net.train(was)
    return {f"val_{k}": float(np.mean([r[k] for r in rows])) for k in NIGHT_METRICS} | {"val_nights": n}


LOG_FIELDS = (
    "kind", "global_step", "update", "sps", "episodes", "ep_shade_reward", "ep_embers_caught", "ep_catches",
    "ep_drains", "ep_keeper_scores", "pg_loss", "v_loss", "entropy", "approx_kl", "clipfrac", "explained_var",
    "lr", "agents_per_step", "val_nights", *(f"val_{k}" for k in NIGHT_METRICS),
)


def _fmt(v: object) -> object:
    return f"{v:.6g}" if isinstance(v, float) else v


def train(cfg: MAPPOConfig, out_dir: str | Path, progress: bool = True) -> Dict[str, object]:
    """Runs MAPPO and returns a summary. On Windows call from under `if __name__ == "__main__":`."""
    assert cfg.critic in ("central", "local")
    out = Path(out_dir)
    out.mkdir(parents=True, exist_ok=True)
    assert cfg.batch_size % cfg.num_minibatches == 0
    cfg_doc = dataclasses.asdict(cfg)
    _write_json(out / "config.json", cfg_doc)

    np.random.seed(cfg.seed)
    torch.manual_seed(cfg.seed)
    torch.set_num_threads(cfg.torch_threads)
    actor = load_weights(cfg.init_weights) if cfg.init_weights else PolicyNet(SHADE_ACTIONS)
    assert actor.n_actions == SHADE_ACTIONS, "init_weights is not a Shade actor"
    critic = CriticNet(cfg.districts) if cfg.critic == "central" else None
    params = list(actor.parameters()) + (list(critic.parameters()) if critic is not None else [])
    opt = torch.optim.Adam(params, lr=cfg.lr, eps=1e-5)

    fns = [functools.partial(make_env, cfg.population, cfg.districts, tuple(cfg.keeper_eps_range)) for _ in range(cfg.num_envs)]
    if cfg.async_envs:
        envs: gym.vector.VectorEnv = AsyncVectorEnv(fns, context="spawn", autoreset_mode=AutoresetMode.SAME_STEP)
    else:
        envs = SyncVectorEnv(fns, autoreset_mode=AutoresetMode.SAME_STEP)

    T, N, K, S = cfg.num_steps, cfg.num_envs, max_shades(cfg.districts), state_dim(cfg.districts)
    obs_buf = np.zeros((T, N, K, OBS_DIM), dtype=np.float32)
    act_mask = np.zeros((T, N, K), dtype=np.float32)
    state_buf = np.zeros((T, N, S), dtype=np.float32) if critic is not None else None
    act_buf = np.zeros((T, N, K), dtype=np.int64)
    logp_buf = np.zeros((T, N, K), dtype=np.float32)
    rew_buf = np.zeros((T, N), dtype=np.float32)
    done_buf = np.zeros((T, N), dtype=np.float32)
    val_buf = np.zeros((T, N), dtype=np.float32)

    log_file = open(out / "train_log.csv", "w", newline="", encoding="utf-8")
    log = csv.DictWriter(log_file, fieldnames=LOG_FIELDS)
    log.writeheader()
    win: Dict[str, Deque[float]] = {k: deque(maxlen=cfg.stats_window) for k in ("shade_reward", "embers_caught", "catches", "drains", "keeper_scores")}
    episodes, global_step = 0, 0
    best: Optional[float] = None
    last_val: Dict[str, float] = {}
    last_eval_step = -1
    eval_on = cfg.eval_every > 0 and cfg.eval_nights > 0
    next_eval = cfg.eval_every if eval_on else None

    def values(obs: np.ndarray, active: np.ndarray, state: Optional[np.ndarray]) -> torch.Tensor:
        """Team value per env row: critic(state), or the mean actor value over active Shades."""
        if critic is not None:
            return critic(torch.from_numpy(state))
        rows, slots = np.nonzero(active)
        _, v = actor(torch.from_numpy(obs[rows, slots]))
        tot = torch.zeros(active.shape[0]).index_add_(0, torch.from_numpy(rows), v)
        return tot / torch.from_numpy(np.maximum(active.sum(1), 1.0))

    def run_eval(update: int) -> None:
        nonlocal best, last_val, last_eval_step
        torch.set_num_threads(1)
        last_val = validate(actor, cfg.eval_nights, cfg.districts)
        last_eval_step = global_step
        log.writerow({"kind": "val", "global_step": global_step, "update": update, **{k: _fmt(v) for k, v in last_val.items()}})
        log_file.flush()
        score = last_val["val_shade_reward"]
        if best is None or score > best:
            best = score
            _write_json(out / "best.json", export_weights(actor, {"seed": cfg.seed, "step": global_step, "role": "shade",
                                                                   "critic": cfg.critic, "val": last_val, "config": cfg_doc}))
        if progress:
            print(f"[val] step {global_step}: shade reward {score:.3f} embers {last_val['val_embers_caught']:.2f} "
                  f"catches {last_val['val_catches']:.1f} drains {last_val['val_drains']:.2f} "
                  f"keepers {last_val['val_keeper_scores']:.1f} | best {best:.3f}", flush=True)

    def save_last() -> None:
        _write_json(out / "last.json", export_weights(actor, {"seed": cfg.seed, "step": global_step, "role": "shade",
                                                               "critic": cfg.critic, "val": last_val, "config": cfg_doc}))

    try:
        if eval_on:
            run_eval(0)
        next_obs, _ = envs.reset(seed=[cfg.seed * 1000 + i for i in range(N)])
        next_done = np.zeros(N, dtype=np.float32)
        t_start = time.perf_counter()
        update = 0
        for update in range(1, cfg.num_updates + 1):
            frac = 1.0 - (update - 1) / cfg.num_updates if cfg.anneal_lr else 1.0
            lr_now = cfg.lr * frac
            for g in opt.param_groups:
                g["lr"] = lr_now

            torch.set_num_threads(1)
            for t in range(T):
                o, a_mask, st = split_obs(next_obs, K)
                obs_buf[t] = o
                act_mask[t] = a_mask
                if state_buf is not None:
                    state_buf[t] = st
                done_buf[t] = next_done
                rows, slots = np.nonzero(a_mask)
                with torch.no_grad():
                    logits, _ = actor(torch.from_numpy(o[rows, slots]))
                    dist = torch.distributions.Categorical(logits=logits)
                    a = dist.sample()
                    act_buf[t] = 0
                    logp_buf[t] = 0.0
                    act_buf[t][rows, slots] = a.numpy()
                    logp_buf[t][rows, slots] = dist.log_prob(a).numpy()
                    val_buf[t] = values(o, a_mask, st if state_buf is not None else None).numpy()
                next_obs, reward, term, trunc, infos = envs.step(act_buf[t])
                done = np.logical_or(term, trunc)
                rew_buf[t] = reward * cfg.reward_scale
                next_done = done.astype(np.float32)
                global_step += N
                for i in np.flatnonzero(done):
                    fin = infos["final_info"]
                    for k in win:
                        win[k].append(float(fin[k][i]))
                    episodes += 1

            with torch.no_grad():
                o, a_mask, st = split_obs(next_obs, K)
                last_value = values(o, a_mask, st if state_buf is not None else None).numpy()
            adv, ret = compute_gae(rew_buf, val_buf, done_buf, last_value, next_done, cfg.gamma, cfg.gae_lambda)

            torch.set_num_threads(cfg.torch_threads)
            B = cfg.batch_size
            f_obs = obs_buf.reshape(B, K, OBS_DIM)
            f_mask = act_mask.reshape(B, K)
            f_state = state_buf.reshape(B, S) if state_buf is not None else None
            f_act = torch.from_numpy(act_buf.reshape(B, K))
            f_logp = torch.from_numpy(logp_buf.reshape(B, K))
            f_adv = torch.from_numpy(adv.reshape(B))
            f_ret = torch.from_numpy(ret.reshape(B))
            clipfracs: List[float] = []
            for _ in range(cfg.update_epochs):
                perm = np.random.permutation(B)
                for start in range(0, B, cfg.minibatch_size):
                    mb = perm[start:start + cfg.minibatch_size]
                    m_mask = f_mask[mb]
                    rows, slots = np.nonzero(m_mask)
                    gi = mb[rows]  # flat step index of each active agent sample
                    logits, v_agent = actor(torch.from_numpy(f_obs[gi, slots]))
                    dist = torch.distributions.Categorical(logits=logits)
                    new_logp = dist.log_prob(f_act[gi, slots])
                    entropy = dist.entropy().mean()
                    log_ratio = new_logp - f_logp[gi, slots]
                    ratio = log_ratio.exp()
                    with torch.no_grad():
                        approx_kl = ((ratio - 1) - log_ratio).mean()
                        clipfracs.append(((ratio - 1.0).abs() > cfg.clip).float().mean().item())
                    mb_adv = f_adv[mb]
                    mb_adv = (mb_adv - mb_adv.mean()) / (mb_adv.std() + 1e-8)
                    s_adv = mb_adv[torch.from_numpy(rows)]
                    pg_loss = torch.max(-s_adv * ratio, -s_adv * ratio.clamp(1 - cfg.clip, 1 + cfg.clip)).mean()
                    if critic is not None:
                        new_v = critic(torch.from_numpy(f_state[mb]))
                    else:
                        tot = torch.zeros(len(mb)).index_add_(0, torch.from_numpy(rows), v_agent)
                        new_v = tot / torch.from_numpy(np.maximum(m_mask.sum(1), 1.0))
                    v_loss = 0.5 * ((new_v - f_ret[mb]) ** 2).mean()
                    if update <= cfg.value_warmup_updates:
                        loss = cfg.vf_coef * v_loss  # critic warm-up; with critic="local" the shared trunk still moves
                    else:
                        loss = pg_loss - cfg.ent_coef * entropy + cfg.vf_coef * v_loss
                    opt.zero_grad()
                    loss.backward()
                    nn.utils.clip_grad_norm_(params, cfg.max_grad_norm)
                    opt.step()

            y_pred, y_true = val_buf.reshape(-1), ret.reshape(-1)
            var_y = float(np.var(y_true))
            ev = float("nan") if var_y == 0 else 1.0 - float(np.var(y_true - y_pred)) / var_y
            sps = global_step / (time.perf_counter() - t_start)
            row = {
                "kind": "train", "global_step": global_step, "update": update, "sps": round(sps), "episodes": episodes,
                **{f"ep_{k}": float(np.mean(v)) if v else "" for k, v in win.items()},
                "pg_loss": pg_loss.item(), "v_loss": v_loss.item(), "entropy": entropy.item(),
                "approx_kl": approx_kl.item(), "clipfrac": float(np.mean(clipfracs)), "explained_var": ev,
                "lr": lr_now, "agents_per_step": float(act_mask.sum() / (T * N)),
            }
            log.writerow({k: _fmt(v) for k, v in row.items()})
            log_file.flush()
            if progress:
                sr = f"{row['ep_shade_reward']:.2f}" if win["shade_reward"] else "-"
                em = f"{row['ep_embers_caught']:.2f}" if win["embers_caught"] else "-"
                print(f"step {global_step:>8} | sps {round(sps):>4} | eps {episodes:>4} | shade reward {sr} embers {em} | "
                      f"pg {row['pg_loss']:+.4f} v {row['v_loss']:.4f} ent {row['entropy']:.3f} kl {row['approx_kl']:.4f} "
                      f"ev {ev:.3f} agents {row['agents_per_step']:.2f}", flush=True)
            if eval_on and next_eval is not None and global_step >= next_eval:
                t_eval = time.perf_counter()
                run_eval(update)
                t_start += time.perf_counter() - t_eval  # keep sps about training only
                next_eval = (global_step // cfg.eval_every + 1) * cfg.eval_every
            save_last()
        if eval_on and last_eval_step != global_step:
            run_eval(update)
        save_last()
    finally:
        envs.close()
        log_file.close()
    return {"global_step": global_step, "episodes": episodes, "best_val_shade_reward": best, "last_val": last_val}
