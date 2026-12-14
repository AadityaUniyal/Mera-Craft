"""PPO for the lighter policy (Tallow): a single-file, CleanRL-style trainer.

Trains `PolicyNet` (model.py) as lighter 1 in `LanternfallV2Env`, against the
scripted Keeper proxy on team 0. Standard PPO: clipped surrogate objective,
GAE(lambda), optional value clipping, per-minibatch advantage normalisation,
entropy bonus, global grad-norm clipping and a linear learning-rate anneal.

Episode boundaries. Nights end by termination at tick `ticks_per_night`; the
env never truncates. The vector env runs with `AutoresetMode.SAME_STEP`
(gymnasium >= 1.0): the step that ends a night returns done=True together with
the *reset* observation of the next night, and the final step's info under
`infos["final_info"]`. That is exactly the classic gym convention CleanRL's GAE
assumes: `dones[t]` marks that `obs[t]` is the first observation of a new
night, so the value of `obs[t]` is never bootstrapped into `rewards[t-1]`. The
default NEXT_STEP mode would instead insert one dummy transition after every
done (reset obs, reward 0, action ignored) that would have to be masked out of
the loss; SAME_STEP avoids that. Because nights only terminate, a terminal
next-value of 0 is correct (no truncation bootstrap is needed).

Validation. Every `eval_every` env steps (and once on the untrained net at
step 0, as a baseline, and once on the final weights) the policy plays
`eval_nights` fixed validation maps twice: greedily (argmax) and sampled (from
a private, fixed-seed generator, so evaluation never perturbs the training RNG
and every evaluation sees the same sampling stream). Early on the greedy policy
tends to collapse to a single action and Tallow scores 0, so the greedy diff
then only moves with the Keeper's score; the sampled Tallow score / return are
the signals that can move first. best.json is chosen by the key
(val_diff, val_tallow, sval_tallow, sval_return), compared lexicographically.

Outputs in `out_dir`: config.json, train_log.csv, last.json / best.json
(exported weights, `export_weights` format with meta), last.pt (model +
optimizer + counters + log windows + LR-anneal state, for `resume=True`).
"""

from __future__ import annotations

import csv
import dataclasses
import functools
import json
import time
import warnings
from collections import deque
from dataclasses import dataclass
from pathlib import Path
from typing import Deque, Dict, List, Optional, Sequence, Tuple

import gymnasium as gym
import numpy as np
import torch
from gymnasium.vector import AsyncVectorEnv, AutoresetMode, SyncVectorEnv
from torch import nn

from .env import LanternfallV2Env
from .model import PolicyNet, export_weights, load_weights
from .sim import SPEC

TEAMS = (0, 1)  # team 0: scripted Keeper proxy, team 1: Tallow (the learner)
AGENT = 1
EVAL_KEEPER_EPS = 20
EVAL_SAMPLE_SEED = 0  # seed of the private generator used by sampled validation

LOG_FIELDS = (
    "kind", "global_step", "update", "sps", "episodes", "ep_return", "tallow_score", "keeper_score",
    "pg_loss", "v_loss", "entropy", "approx_kl", "clipfrac", "explained_var", "lr",
    "val_nights", "val_diff", "val_win_rate", "val_tallow", "val_keeper", "val_return",
    "sval_diff", "sval_win_rate", "sval_tallow", "sval_keeper", "sval_return",
)
# Config fields that may change on resume without warning.
RESUME_FREE_FIELDS = ("total_steps", "eval_every", "eval_nights", "torch_threads", "async_envs")


@dataclass
class PPOConfig:
    seed: int = 1
    total_steps: int = 1_000_000  # env steps summed over all envs
    num_envs: int = 12
    num_steps: int = 160  # rollout length per env per update (batch 1920)
    gamma: float = 0.995
    gae_lambda: float = 0.95
    lr: float = 2.5e-4
    anneal_lr: bool = True
    update_epochs: int = 4
    num_minibatches: int = 4
    clip: float = 0.2
    clip_vloss: bool = False  # returns are not clipped like Atari's, so a +-clip value band would stall the critic
    ent_coef: float = 0.01
    vf_coef: float = 0.5
    max_grad_norm: float = 0.5
    districts: int = 1
    keeper_eps_range: Tuple[int, int] = (0, 40)
    torch_threads: int = 4  # for the update; rollout inference (batch = num_envs) runs on one thread, which measured faster
    eval_every: int = 100_000  # env steps between validation runs; 0 disables
    eval_nights: int = 16  # validation nights per run (each played greedy and sampled); 0 disables
    async_envs: bool = True
    stats_window: int = 32  # finished episodes averaged in the training log
    shaping: float = 1.0  # potential-based shaping coefficient in the training env (env.py); 0 disables
    reward_scale: float = 0.1  # rewards are multiplied by this before GAE (keeps value targets near unit scale)
    init_weights: Optional[str] = None  # warm start (e.g. the behaviour-cloned policy from bc.py); exported-weights JSON
    value_warmup_updates: int = 0  # first updates train only the value head, so a warm-started policy is not
    # pushed around by advantages from an untrained critic

    @property
    def batch_size(self) -> int:
        return self.num_envs * self.num_steps

    @property
    def minibatch_size(self) -> int:
        return self.batch_size // self.num_minibatches

    @property
    def num_updates(self) -> int:
        return max(1, self.total_steps // self.batch_size)


def compute_gae(
    rewards: np.ndarray,
    values: np.ndarray,
    dones: np.ndarray,
    last_value: np.ndarray,
    last_done: np.ndarray,
    gamma: float,
    lam: float,
) -> Tuple[np.ndarray, np.ndarray]:
    """Generalised advantage estimation over a [T, N] rollout.

    `dones[t]` is 1 when `obs[t]` starts a new episode (the step before it ended
    one); `last_value` / `last_done` describe the observation after the rollout.
    Returns (advantages, returns), both [T, N] float32, returns = adv + values.
    """
    T = rewards.shape[0]
    adv = np.zeros_like(rewards, dtype=np.float32)
    gae = np.zeros(rewards.shape[1:], dtype=np.float32)
    for t in reversed(range(T)):
        if t == T - 1:
            next_nonterminal = 1.0 - last_done.astype(np.float32)
            next_value = last_value
        else:
            next_nonterminal = 1.0 - dones[t + 1].astype(np.float32)
            next_value = values[t + 1]
        delta = rewards[t] + gamma * next_value * next_nonterminal - values[t]
        gae = delta + gamma * lam * next_nonterminal * gae
        adv[t] = gae
    return adv, (adv + values).astype(np.float32)


def make_env(districts: int, keeper_eps_range: Tuple[int, int], shaping: float = 0.0, gamma: float = 0.995) -> gym.Env:
    """Validation envs use the default shaping=0, so `val_return` is the true (unshaped) return."""
    return LanternfallV2Env(
        districts=districts, teams=TEAMS, agent=AGENT, keeper_eps_range=tuple(keeper_eps_range),
        shaping=shaping, shaping_gamma=gamma,
    )


def validation_seeds(n: int) -> List[int]:
    lo, hi = SPEC["seeds"]["validation"]
    assert n <= hi - lo + 1
    return list(range(lo, lo + n))


@torch.no_grad()
def evaluate(
    net: PolicyNet,
    map_seeds: Sequence[int],
    districts: int = 1,
    keeper_eps: int = EVAL_KEEPER_EPS,
    sample_seed: Optional[int] = None,
    prefix: str = "val",
) -> Dict[str, float]:
    """Plays one night per map seed, all nights stepped in lockstep with batched forwards.

    Greedy (argmax) when `sample_seed` is None, otherwise actions are sampled
    from the policy with a private `torch.Generator(sample_seed)` (the global
    torch RNG is untouched). Returns, under keys `{prefix}_*`: night count, mean
    diff (Tallow team score - Keeper team score), win rate (strictly higher
    team score; ties are not wins), mean Tallow / Keeper score and mean Tallow
    episodic return (sum of the env's shaped rewards).
    """
    envs = [make_env(districts, (keeper_eps, keeper_eps)) for _ in map_seeds]
    obs = np.stack([e.reset(seed=s, options={"map_seed": s})[0] for e, s in zip(envs, map_seeds)])
    tallow = np.zeros(len(envs))
    keeper = np.zeros(len(envs))
    ret = np.zeros(len(envs))
    live = np.ones(len(envs), dtype=bool)
    gen = torch.Generator().manual_seed(sample_seed) if sample_seed is not None else None
    was_training = net.training
    net.eval()
    try:
        while live.any():
            logits, _ = net(torch.as_tensor(obs, dtype=torch.float32))
            if gen is None:
                actions = logits.argmax(dim=1).numpy()
            else:
                actions = torch.multinomial(torch.softmax(logits, dim=1), 1, generator=gen)[:, 0].numpy()
            for i in np.flatnonzero(live):
                o, r, term, trunc, info = envs[i].step(int(actions[i]))
                obs[i] = o
                ret[i] += r
                if term or trunc:
                    live[i] = False
                    tallow[i] = info["agent_team_score"]
                    keeper[i] = max(info["other_team_scores"])
    finally:
        net.train(was_training)
    diff = tallow - keeper
    return {
        f"{prefix}_nights": len(envs),
        f"{prefix}_diff": float(diff.mean()),
        f"{prefix}_win_rate": float((diff > 0).mean()),
        f"{prefix}_tallow": float(tallow.mean()),
        f"{prefix}_keeper": float(keeper.mean()),
        f"{prefix}_return": float(ret.mean()),
    }


def validate(net: PolicyNet, map_seeds: Sequence[int], districts: int = 1) -> Dict[str, float]:
    """Greedy (`val_*`) plus sampled (`sval_*`) evaluation on the same maps."""
    res = evaluate(net, map_seeds, districts)
    res.update(evaluate(net, map_seeds, districts, sample_seed=EVAL_SAMPLE_SEED, prefix="sval"))
    del res["sval_nights"]
    return res


def selection_key(val: Dict[str, float]) -> Tuple[float, float, float, float]:
    """best.json ordering: greedy diff first, then tie-breaks that move earlier in training."""
    return (val["val_diff"], val["val_tallow"], val["sval_tallow"], val["sval_return"])


def _final_scores(infos: dict, i: int) -> Tuple[float, float]:
    """Tallow and best rival team score of env i's finished night (SAME_STEP final_info)."""
    fin = infos["final_info"]
    rivals = fin["other_team_scores"][i]
    return float(fin["agent_team_score"][i]), float(max(rivals))


def _seed_everything(seed: int) -> None:
    np.random.seed(seed)
    torch.manual_seed(seed)


def _write_json(path: Path, doc: object) -> None:
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_text(json.dumps(doc) + "\n", encoding="utf-8", newline="\n")
    # Atomic, so a reader never sees half a file. On Windows a sync client (OneDrive) or virus scanner can
    # briefly hold the target open, and os.replace then fails with "Access is denied": retry a few times.
    for attempt in range(10):
        try:
            tmp.replace(path)
            return
        except PermissionError:
            if attempt == 9:
                raise
            time.sleep(0.2 * (attempt + 1))


def _fmt(v: object) -> object:
    return f"{v:.6g}" if isinstance(v, float) else v


def train(cfg: PPOConfig, out_dir: str | Path, resume: bool = False, progress: bool = True) -> Dict[str, object]:
    """Runs PPO and returns a summary dict. On Windows, call from under `if __name__ == "__main__":`
    when `cfg.async_envs` is set (worker processes use the spawn start method)."""
    out = Path(out_dir)
    out.mkdir(parents=True, exist_ok=True)
    assert cfg.batch_size % cfg.num_minibatches == 0, "num_envs * num_steps must divide into minibatches"
    cfg_doc = dataclasses.asdict(cfg)
    _write_json(out / "config.json", cfg_doc)

    _seed_everything(cfg.seed)
    torch.set_num_threads(cfg.torch_threads)
    net = load_weights(cfg.init_weights) if cfg.init_weights else PolicyNet()
    opt = torch.optim.Adam(net.parameters(), lr=cfg.lr, eps=1e-5)

    global_step, start_update = 0, 1
    best_key: Optional[Tuple[float, ...]] = None
    episodes, last_eval_step = 0, -1
    last_val: Dict[str, float] = {}
    windows: Dict[str, List[float]] = {"ret": [], "tallow": [], "keeper": []}
    # Linear LR anneal anchored at the last update done: lr(u) = lr * f_a * (N + 1 - u) / (N + 1 - a), where
    # a is the anchor update, f_a the LR fraction used there and N = num_updates. A fresh run uses the virtual
    # anchor a = 0, f_0 = (N + 1) / N, which gives CleanRL's lr * (1 - (u - 1) / N). On resume the anchor is the
    # checkpoint's update, so the schedule is unchanged if total_steps is, and continues smoothly from the last
    # LR used (never jumping up, never stuck at 0) if total_steps grew.
    anneal_anchor, anneal_frac = 0, (cfg.num_updates + 1) / cfg.num_updates
    resumed = resume and (out / "last.pt").exists()
    if resumed:
        ck = torch.load(out / "last.pt", weights_only=False)
        changed = sorted(k for k, v in ck["config"].items() if k not in RESUME_FREE_FIELDS and cfg_doc.get(k) != v)
        if changed:
            warnings.warn(f"resuming {out} with changed config fields {changed}", stacklevel=2)
        net.load_state_dict(ck["model"])
        opt.load_state_dict(ck["optimizer"])
        global_step, start_update = ck["global_step"], ck["update"] + 1
        best_key = tuple(ck["best_key"]) if ck["best_key"] is not None else None
        episodes, last_eval_step, last_val = ck["episodes"], ck["last_eval_step"], ck["last_val"]
        windows = ck["windows"]
        anneal_anchor, anneal_frac = ck["update"], ck["lr_frac"]
        torch.set_rng_state(ck["torch_rng"])
        np.random.set_state(ck["np_rng"])

    fns = [
        functools.partial(make_env, cfg.districts, tuple(cfg.keeper_eps_range), cfg.shaping, cfg.gamma)
        for _ in range(cfg.num_envs)
    ]
    if cfg.async_envs:
        envs: gym.vector.VectorEnv = AsyncVectorEnv(fns, context="spawn", autoreset_mode=AutoresetMode.SAME_STEP)
    else:
        envs = SyncVectorEnv(fns, autoreset_mode=AutoresetMode.SAME_STEP)

    T, N, D = cfg.num_steps, cfg.num_envs, envs.single_observation_space.shape[0]
    obs_buf = np.zeros((T, N, D), dtype=np.float32)
    act_buf = np.zeros((T, N), dtype=np.int64)
    logp_buf = np.zeros((T, N), dtype=np.float32)
    rew_buf = np.zeros((T, N), dtype=np.float32)
    done_buf = np.zeros((T, N), dtype=np.float32)
    val_buf = np.zeros((T, N), dtype=np.float32)

    log_new = not (resume and (out / "train_log.csv").exists())
    log_file = open(out / "train_log.csv", "w" if log_new else "a", newline="", encoding="utf-8")
    log = csv.DictWriter(log_file, fieldnames=LOG_FIELDS)
    if log_new:
        log.writeheader()

    ep_ret: Deque[float] = deque(windows["ret"], maxlen=cfg.stats_window)
    ep_tallow: Deque[float] = deque(windows["tallow"], maxlen=cfg.stats_window)
    ep_keeper: Deque[float] = deque(windows["keeper"], maxlen=cfg.stats_window)
    running_ret = np.zeros(N, dtype=np.float64)
    next_eval = (global_step // cfg.eval_every + 1) * cfg.eval_every if cfg.eval_every > 0 else None
    eval_on = cfg.eval_every > 0 and cfg.eval_nights > 0
    val_seeds = validation_seeds(cfg.eval_nights) if eval_on else []

    def lr_frac(update: int) -> float:
        if not cfg.anneal_lr:
            return 1.0
        return anneal_frac * (cfg.num_updates + 1 - update) / max(1, cfg.num_updates + 1 - anneal_anchor)

    def run_eval(update: int) -> None:
        nonlocal best_key, last_val, last_eval_step
        last_val = validate(net, val_seeds, cfg.districts)
        last_eval_step = global_step
        log.writerow({"kind": "val", "global_step": global_step, "update": update, **{k: _fmt(v) for k, v in last_val.items()}})
        log_file.flush()
        key = selection_key(last_val)
        if best_key is None or key > best_key:
            best_key = key
            meta = {"seed": cfg.seed, "step": global_step, "val": last_val, "config": cfg_doc}
            _write_json(out / "best.json", export_weights(net, meta))
        if progress:
            tag = " (untrained baseline)" if global_step == 0 else ""
            print(f"[val] step {global_step}{tag}: greedy diff {last_val['val_diff']:+.2f} win {last_val['val_win_rate']:.2f} "
                  f"tallow {last_val['val_tallow']:.2f} keeper {last_val['val_keeper']:.2f} | sampled diff "
                  f"{last_val['sval_diff']:+.2f} tallow {last_val['sval_tallow']:.2f} return {last_val['sval_return']:+.3f} "
                  f"| best diff {best_key[0]:+.2f}", flush=True)

    def save_last(update: int) -> None:
        meta = {"seed": cfg.seed, "step": global_step, "val": last_val, "config": cfg_doc}
        _write_json(out / "last.json", export_weights(net, meta))
        torch.save({
            "model": net.state_dict(), "optimizer": opt.state_dict(), "global_step": global_step, "update": update,
            "best_key": best_key, "episodes": episodes, "last_eval_step": last_eval_step, "last_val": last_val,
            "windows": {"ret": list(ep_ret), "tallow": list(ep_tallow), "keeper": list(ep_keeper)},
            "lr_frac": lr_frac(update), "config": cfg_doc,
            "torch_rng": torch.get_rng_state(), "np_rng": np.random.get_state(),
        }, out / "last.pt")

    try:
        if eval_on and not resumed:
            run_eval(0)  # untrained baseline: later rows are only meaningful relative to this one
        # Env i draws its map seeds (train range) and Keeper eps from its own RNG, seeded once here;
        # after that, autoreset continues that RNG, so the whole map sequence is reproducible.
        # A resumed run offsets the seeds so it does not replay the same maps.
        offset = global_step
        next_obs, _ = envs.reset(seed=[cfg.seed * 1000 + i + offset for i in range(N)])
        next_done = np.zeros(N, dtype=np.float32)
        t_start, step_start = time.perf_counter(), global_step
        update = start_update - 1
        for update in range(start_update, cfg.num_updates + 1):
            lr_now = cfg.lr * lr_frac(update)
            for g in opt.param_groups:
                g["lr"] = lr_now

            # --- rollout ---
            torch.set_num_threads(1)
            for t in range(T):
                obs_buf[t] = next_obs
                done_buf[t] = next_done
                with torch.no_grad():
                    logits, value = net(torch.as_tensor(next_obs, dtype=torch.float32))
                    dist = torch.distributions.Categorical(logits=logits)
                    action = dist.sample()
                act_buf[t] = action.numpy()
                logp_buf[t] = dist.log_prob(action).numpy()
                val_buf[t] = value.numpy()
                next_obs, reward, term, trunc, infos = envs.step(act_buf[t])
                done = np.logical_or(term, trunc)
                rew_buf[t] = reward * cfg.reward_scale
                next_done = done.astype(np.float32)
                global_step += N
                running_ret += reward  # shaped, unscaled: the log's ep_return is the training signal per night
                for i in np.flatnonzero(done):
                    tallow, keeper = _final_scores(infos, i)
                    ep_ret.append(float(running_ret[i]))
                    ep_tallow.append(tallow)
                    ep_keeper.append(keeper)
                    running_ret[i] = 0.0
                    episodes += 1

            with torch.no_grad():
                _, last_value = net(torch.as_tensor(next_obs, dtype=torch.float32))
            adv, ret = compute_gae(rew_buf, val_buf, done_buf, last_value.numpy(), next_done, cfg.gamma, cfg.gae_lambda)

            # --- optimise ---
            torch.set_num_threads(cfg.torch_threads)
            b_obs = torch.as_tensor(obs_buf.reshape(-1, D))
            b_act = torch.as_tensor(act_buf.reshape(-1))
            b_logp = torch.as_tensor(logp_buf.reshape(-1))
            b_adv = torch.as_tensor(adv.reshape(-1))
            b_ret = torch.as_tensor(ret.reshape(-1))
            b_val = torch.as_tensor(val_buf.reshape(-1))
            clipfracs: List[float] = []
            for _ in range(cfg.update_epochs):
                perm = torch.randperm(cfg.batch_size)
                for start in range(0, cfg.batch_size, cfg.minibatch_size):
                    mb = perm[start:start + cfg.minibatch_size]
                    logits, new_v = net(b_obs[mb])
                    dist = torch.distributions.Categorical(logits=logits)
                    new_logp = dist.log_prob(b_act[mb])
                    entropy = dist.entropy().mean()
                    log_ratio = new_logp - b_logp[mb]
                    ratio = log_ratio.exp()
                    with torch.no_grad():
                        approx_kl = ((ratio - 1) - log_ratio).mean()  # k3 estimator, always >= 0
                        clipfracs.append(((ratio - 1.0).abs() > cfg.clip).float().mean().item())
                    mb_adv = b_adv[mb]
                    mb_adv = (mb_adv - mb_adv.mean()) / (mb_adv.std() + 1e-8)
                    pg_loss = torch.max(-mb_adv * ratio, -mb_adv * ratio.clamp(1 - cfg.clip, 1 + cfg.clip)).mean()
                    if cfg.clip_vloss:
                        v_clipped = b_val[mb] + (new_v - b_val[mb]).clamp(-cfg.clip, cfg.clip)
                        v_loss = 0.5 * torch.max((new_v - b_ret[mb]) ** 2, (v_clipped - b_ret[mb]) ** 2).mean()
                    else:
                        v_loss = 0.5 * ((new_v - b_ret[mb]) ** 2).mean()
                    if update <= cfg.value_warmup_updates:
                        loss = cfg.vf_coef * v_loss  # critic warm-up: the policy is left as it was
                    else:
                        loss = pg_loss - cfg.ent_coef * entropy + cfg.vf_coef * v_loss
                    opt.zero_grad()
                    loss.backward()
                    nn.utils.clip_grad_norm_(net.parameters(), cfg.max_grad_norm)
                    opt.step()

            y_pred, y_true = val_buf.reshape(-1), ret.reshape(-1)
            var_y = float(np.var(y_true))
            explained_var = float("nan") if var_y == 0 else 1.0 - float(np.var(y_true - y_pred)) / var_y
            sps = (global_step - step_start) / (time.perf_counter() - t_start)
            row = {
                "kind": "train", "global_step": global_step, "update": update, "sps": round(sps),
                "episodes": episodes,
                "ep_return": float(np.mean(ep_ret)) if ep_ret else "",
                "tallow_score": float(np.mean(ep_tallow)) if ep_tallow else "",
                "keeper_score": float(np.mean(ep_keeper)) if ep_keeper else "",
                "pg_loss": pg_loss.item(), "v_loss": v_loss.item(), "entropy": entropy.item(),
                "approx_kl": approx_kl.item(), "clipfrac": float(np.mean(clipfracs)),
                "explained_var": explained_var, "lr": lr_now,
            }
            log.writerow({k: _fmt(v) for k, v in row.items()})
            log_file.flush()
            if progress:
                er = f"{row['ep_return']:.3f}" if ep_ret else "-"
                sc = f"{row['tallow_score']:.2f} vs {row['keeper_score']:.2f}" if ep_ret else "-"
                print(f"step {global_step:>9} | sps {round(sps):>5} | eps {episodes:>4} | return {er} | score {sc} | "
                      f"pg {row['pg_loss']:+.4f} v {row['v_loss']:.4f} ent {row['entropy']:.3f} "
                      f"kl {row['approx_kl']:.4f} clip {row['clipfrac']:.3f} ev {explained_var:.3f}", flush=True)

            if eval_on and next_eval is not None and global_step >= next_eval:
                run_eval(update)
                next_eval = (global_step // cfg.eval_every + 1) * cfg.eval_every
                t_start, step_start = time.perf_counter(), global_step  # keep sps about training only
            save_last(update)

        if eval_on and last_eval_step != global_step:
            run_eval(update)  # always finish with a validation of the final weights
        save_last(update)
    finally:
        envs.close()
        log_file.close()

    return {
        "global_step": global_step,
        "episodes": episodes,
        "mean_return": float(np.mean(ep_ret)) if ep_ret else None,
        "best_val_diff": best_key[0] if best_key is not None else None,
        "last_val": last_val,
    }
