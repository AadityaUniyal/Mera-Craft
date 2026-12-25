"""Behaviour cloning of the scripted Shade team, as a warm start for MAPPO (Week 5).

Behaviour: the scripted team itself (brains.ShadeTeam), whose moves already include its 20% random
moves, so the data visits off-route states. Labels: the same team's move with the random branch
removed (`chase_labels`): step to the strictly lowest neighbour of the chase field (or the lure
field when a lure is in range), or stay. One sample per active Shade per decision, observed with the
Shade's own observation. Keepers come from the *train* population, as in MAPPO training.

The labels use information the actor does not have (the BFS field reaches every non-stunned
lighter within 16 cells, carrying or not; the observation's far vector only points at the nearest
*carrying* one), so imitation cannot be perfect; MAPPO fine-tuning is meant to close that gap.
"""

from __future__ import annotations

from concurrent.futures import ProcessPoolExecutor
from typing import List, Sequence, Tuple

import numpy as np

from .brains import NEIGHBOURS, ShadeTeam
from .shade_env import POPULATIONS, ShadeNight
from .sim import SPEC, Sim, bfs_multi

EPS_CHOICES = (0, 20, 40)


def chase_labels(sim: Sim) -> List[int]:
    """ShadeTeam.act without its random moves (no RNG draws): the noise-free scripted action per Shade."""
    sh = SPEC["shade"]
    acts = [0] * len(sim.shades)
    if sim.tick % sh["move_every"] != 0 or not sim.shades:
        return acts
    lit = sim.lit_now()
    sources = [(lt.x, lt.y) for lt in sim.lighters if lt.stun == 0 and not sim.smoked(lt.x, lt.y)]
    field = bfs_multi(sim.size, sources, sim.smask, lit, sh["sense_radius"]) if sources else None
    lure = bfs_multi(sim.size, [(l.x, l.y) for l in sim.lures], sim.smask, lit, sh["lure_radius"]) if sim.lures else None
    for k, s in enumerate(sim.shades):
        if s.sated > 0:
            continue
        f = lure if lure is not None and lure[s.y][s.x] <= sh["lure_radius"] else field
        if f is None:
            continue
        best = f[s.y][s.x]
        for d, (dx, dy) in enumerate(NEIGHBOURS):
            if sim.smask[s.y][s.x][d] and not lit[s.y + dy][s.x + dx] and f[s.y + dy][s.x + dx] < best:
                best = f[s.y + dy][s.x + dx]
                acts[k] = d + 1
    return acts


def collect_night(map_seed: int, member_index: int, keeper_eps: int) -> Tuple[np.ndarray, np.ndarray]:
    member = POPULATIONS["train"][member_index]
    night = ShadeNight(map_seed, member, keeper_eps)
    team = ShadeTeam(map_seed)
    obs: List[np.ndarray] = []
    labels: List[int] = []
    pending = night.begin()
    while pending:
        o, act = night.shade_obs()
        lab = chase_labels(night.sim)
        for j in np.flatnonzero(act):
            obs.append(o[j])
            labels.append(lab[j])
        _, pending = night.decide(team.act(night.sim))
    if not obs:
        return np.zeros((0, o.shape[1]), dtype=np.float32), np.zeros(0, dtype=np.int64)
    return np.stack(obs), np.asarray(labels, dtype=np.int64)


def _one(args):
    import torch

    torch.set_num_threads(1)
    return collect_night(*args)


def plan(map_seeds: Sequence[int]) -> List[Tuple[int, int, int]]:
    """Night j: member j % len(train population), Keeper eps EPS_CHOICES[(j // len) % 3]."""
    n = len(POPULATIONS["train"])
    return [(s, j % n, EPS_CHOICES[(j // n) % len(EPS_CHOICES)]) for j, s in enumerate(map_seeds)]


def collect(map_seeds: Sequence[int], workers: int = 8) -> Tuple[np.ndarray, np.ndarray]:
    with ProcessPoolExecutor(max_workers=workers) as pool:
        parts = list(pool.map(_one, plan(map_seeds), chunksize=4))
    return np.concatenate([p[0] for p in parts]), np.concatenate([p[1] for p in parts])
