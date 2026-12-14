"""Behaviour cloning of the scripted lighter: a warm start for PPO.

Pure PPO from a random network barely moved in a 300k-step pilot (Tallow
scored 0 on validation; see docs/TRAINING.md). The carry-an-ember loop is long
and sparse, so we first imitate the scripted baseline and then let PPO improve
on it. The evaluation always reports the BC-only policy as its own baseline, so
any gain claimed for PPO is measured against the imitation it started from.

Data collection is DAgger-style (Ross et al., 2011, one round): the behaviour
policy is the scripted brain with `act_eps_pct` random actions, so the data
covers states slightly off the scripted path, and every state is labelled with
the action the noise-free scripted brain would take there.
"""

from __future__ import annotations

from concurrent.futures import ProcessPoolExecutor
from typing import Dict, Sequence, Tuple

import numpy as np
import torch
from torch import nn

from .brains import Cast, ScriptedLighter
from .model import PolicyNet
from .obs import OBS_DIM, observe
from .sim import N_LIGHTER_ACTIONS, Sim
from ..sim import Rng

AGENT = 1
TEAMS = (0, 1)


def collect_night(map_seed: int, act_eps_pct: int = 20, keeper_eps: int = 20, districts: int = 1) -> Tuple[np.ndarray, np.ndarray]:
    """One night of (observation, scripted label) pairs for lighter AGENT."""
    sim = Sim(map_seed, districts, TEAMS)
    cast = Cast(sim, map_seed, [keeper_eps, 0])
    teacher = ScriptedLighter(map_seed, AGENT, 0)
    noise = Rng(map_seed * 977 + 13)
    obs = np.zeros((sim_ticks(), OBS_DIM), dtype=np.float32)
    labels = np.zeros(sim_ticks(), dtype=np.int64)
    t = 0
    while not sim.done:
        obs[t] = observe(sim, "lighter", AGENT)
        label = teacher.act(sim, AGENT)
        labels[t] = label
        act = noise.int(N_LIGHTER_ACTIONS) if noise.int(100) < act_eps_pct else label
        la, sa, ta, ma = cast.actions(sim, {AGENT: act})
        sim.step(la, sa, ta, ma)
        t += 1
    return obs[:t], labels[:t]


def sim_ticks() -> int:
    from .sim import SPEC

    return SPEC["ticks_per_night"]


def _collect_one(args):
    return collect_night(*args)


def collect(map_seeds: Sequence[int], act_eps_pct: int = 20, keeper_eps: int = 20, districts: int = 1, workers: int = 8):
    jobs = [(s, act_eps_pct, keeper_eps, districts) for s in map_seeds]
    if workers <= 1:
        parts = [_collect_one(j) for j in jobs]
    else:
        with ProcessPoolExecutor(workers) as ex:
            parts = list(ex.map(_collect_one, jobs))
    return np.concatenate([p[0] for p in parts]), np.concatenate([p[1] for p in parts])


def train_bc(
    net: PolicyNet,
    obs: np.ndarray,
    labels: np.ndarray,
    epochs: int = 4,
    batch: int = 512,
    lr: float = 1e-3,
    seed: int = 0,
    val_frac: float = 0.1,
) -> Dict[str, float]:
    """Cross-entropy on the policy head only (the value head is left for PPO). Returns accuracies."""
    g = torch.Generator().manual_seed(seed)
    n = obs.shape[0]
    perm = torch.randperm(n, generator=g)
    n_val = int(n * val_frac)
    val_idx, tr_idx = perm[:n_val], perm[n_val:]
    X = torch.from_numpy(obs)
    Y = torch.from_numpy(labels)
    opt = torch.optim.Adam([p for name, p in net.named_parameters() if not name.startswith("v.")], lr=lr)
    loss_fn = nn.CrossEntropyLoss()
    for _ in range(epochs):
        order = tr_idx[torch.randperm(tr_idx.shape[0], generator=g)]
        for s in range(0, order.shape[0], batch):
            mb = order[s:s + batch]
            logits, _ = net(X[mb])
            loss = loss_fn(logits, Y[mb])
            opt.zero_grad()
            loss.backward()
            opt.step()

    def acc(idx) -> float:
        hit = 0
        with torch.no_grad():
            for s in range(0, idx.shape[0], 4096):
                mb = idx[s:s + 4096]
                hit += int((net(X[mb])[0].argmax(1) == Y[mb]).sum())
        return hit / max(1, idx.shape[0])

    return {"train_acc": acc(tr_idx), "val_acc": acc(val_idx), "samples": int(n)}
