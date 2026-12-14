"""Evaluation protocol for Tallow (GAME_PLAN.md §7.3, §7.5).

Three parts:

1. **Policy adapters.** Every Tallow policy has the same two methods:
   `reset(map_seed, i)` at the start of a night (so brains with their own RNG
   restart exactly as they would in `Cast`), then `act(sim, i) -> int` once per tick.
   `ScriptedLighter` (eps 0) and `RandomLighter` wrap the baselines in brains.py;
   `NetPolicy` runs a PolicyNet greedily (argmax of the logits).

2. **Nights.** `play_night` runs one full race night: Tallow is lighter 1 on
   team 1, the Keeper proxy is the scripted lighter 0 on team 0 with a given
   epsilon, and Shades, the thief and the merchant are scripted (`Cast`).
   Per-night metrics are read from the `sim.step` events only.

3. **Statistics** in the style of rliable (Agarwal et al., 2021): the interquartile
   mean, percentile bootstrap CIs, paired per-seed differences, and a stratified
   bootstrap across training runs. See each function for the exact definition.

Everything is deterministic: same map seeds, policies and keeper epsilons give
identical metrics, and every bootstrap uses its own numpy PCG64 generator.
"""

from __future__ import annotations

from pathlib import Path
from typing import TYPE_CHECKING, Callable, Dict, List, Optional, Sequence, Union

import numpy as np

from . import brains
from .brains import Cast
from .obs import observe
from .sim import SPEC, Sim

if TYPE_CHECKING:  # torch is imported lazily so a baselines-only evaluation does not need it
    from .model import PolicyNet

TALLOW = 1  # lighter index of the learner (team 1, the rival team)
KEEPER = 0  # lighter index of the scripted Keeper proxy (team 0)
TEAMS = (0, 1)
KEEPER_EPS_CYCLE = (0, 20, 40)  # night k of an evaluation uses KEEPER_EPS_CYCLE[k % 3]

# Per-night metrics, in report order. All are numbers; win and draw are 0/1.
METRICS = (
    "tallow_score",
    "keeper_score",
    "diff",
    "win",
    "draw",
    "tallow_lit_at_dawn",
    "keeper_lit_at_dawn",
    "embers_lost_to_shades",
    "times_caught",
    "embers_stolen_from_tallow",
    "scares",
    "embers_recovered",
    "tools_bought",
    "tool_uses",
    "pickups",
    "deposits",
    "douses",
)


# ---- policy adapters ---------------------------------------------------------
class ScriptedPolicy:
    """The scripted lighter from brains.py with eps 0: the baseline every trained Tallow must beat.

    It owns an RNG seeded exactly like `Cast`'s lighter brain, so a night with this
    adapter as Tallow equals a night where Cast drives lighter 1 itself.
    """

    name = "scripted"

    def __init__(self, eps_pct: int = 0) -> None:
        self.eps_pct = eps_pct
        self._brain: Optional[brains.ScriptedLighter] = None

    def reset(self, map_seed: int, i: int) -> None:
        self._brain = brains.ScriptedLighter(map_seed, i, self.eps_pct)

    def act(self, sim: Sim, i: int) -> int:
        assert self._brain is not None, "call reset() first"
        return self._brain.act(sim, i)


class RandomPolicy:
    """Uniform random actions (brains.RandomLighter): the floor."""

    name = "random"

    def __init__(self) -> None:
        self._brain: Optional[brains.RandomLighter] = None

    def reset(self, map_seed: int, i: int) -> None:
        self._brain = brains.RandomLighter(map_seed, i)

    def act(self, sim: Sim, i: int) -> int:
        assert self._brain is not None, "call reset() first"
        return self._brain.act(sim, i)


# Short aliases matching the brain names used in the task description.
ScriptedLighter = ScriptedPolicy
RandomLighter = RandomPolicy


class NetPolicy:
    """A PolicyNet (model.py) acting from `observe(sim, 'lighter', i)`.

    greedy=True takes the argmax of the logits (ties go to the lowest action, as in
    torch.argmax). greedy=False samples from the softmax with a torch generator
    reseeded from the map seed at every reset, so it is still deterministic.
    """

    name = "net"

    def __init__(self, net: Union["PolicyNet", str, Path], greedy: bool = True, name: Optional[str] = None) -> None:
        import torch

        from .model import PolicyNet, load_weights

        self._torch = torch
        self.net = net if isinstance(net, PolicyNet) else load_weights(net)
        self.net.eval()
        self.greedy = greedy
        self.gen = torch.Generator().manual_seed(0)
        if name is not None:
            self.name = name

    def reset(self, map_seed: int, i: int) -> None:
        self.gen.manual_seed(brains.brain_seed(map_seed, i))

    def act(self, sim: Sim, i: int) -> int:
        torch = self._torch
        obs = torch.from_numpy(observe(sim, "lighter", i)).unsqueeze(0)
        with torch.no_grad():
            logits, _ = self.net(obs)
        if self.greedy:
            return int(torch.argmax(logits[0]).item())
        probs = torch.softmax(logits[0], dim=-1)
        return int(torch.multinomial(probs, 1, generator=self.gen).item())


Policy = Union[ScriptedPolicy, RandomPolicy, NetPolicy]


# ---- one night ---------------------------------------------------------------
def tally_events(events: Sequence[dict], i: int) -> Dict[str, int]:
    """Count lighter i's event-derived metrics from a list of sim.step events."""
    out = {
        "embers_lost_to_shades": 0,
        "times_caught": 0,
        "embers_stolen_from_tallow": 0,
        "scares": 0,
        "embers_recovered": 0,
        "tools_bought": 0,
        "tool_uses": 0,
        "pickups": 0,
        "deposits": 0,
        "douses": 0,
    }
    for e in events:
        if e.get("lighter") != i:
            continue
        ty = e["type"]
        if ty == "caught":
            out["times_caught"] += 1
            out["embers_lost_to_shades"] += e["lost"]
        elif ty == "stolen":
            out["embers_stolen_from_tallow"] += 1  # the thief takes one ember per steal
        elif ty == "scare":
            out["scares"] += 1
            out["embers_recovered"] += e["recovered"]
        elif ty == "buy":
            out["tools_bought"] += 1
        elif ty == "tool":
            out["tool_uses"] += 1
        elif ty == "pickup":
            out["pickups"] += 1
        elif ty == "deposit":
            out["deposits"] += 1
        elif ty == "douse":
            out["douses"] += 1
    return out


def play_night(map_seed: int, tallow_policy: Policy, keeper_eps: int, districts: int = 1) -> Dict[str, float]:
    """Play one whole night and return Tallow's per-night metrics (see METRICS).

    Scores are `Sim.team_score` after the last tick, so they include the dawn bonus.
    """
    sim = Sim(map_seed, districts, TEAMS)
    cast = Cast(sim, map_seed, [keeper_eps if i == KEEPER else 0 for i in range(len(TEAMS))])
    tallow_policy.reset(map_seed, TALLOW)
    events: List[dict] = []
    while not sim.done:
        a = int(tallow_policy.act(sim, TALLOW))
        la, sa, ta, ma = cast.actions(sim, {TALLOW: a})
        events.extend(sim.step(la, sa, ta, ma).events)
    t_team, k_team = sim.lighters[TALLOW].team, sim.lighters[KEEPER].team
    ts, ks = sim.team_score(t_team), sim.team_score(k_team)
    out: Dict[str, float] = {
        "tallow_score": ts,
        "keeper_score": ks,
        "diff": ts - ks,
        "win": int(ts > ks),
        "draw": int(ts == ks),
        "tallow_lit_at_dawn": sim.team_lit(t_team),
        "keeper_lit_at_dawn": sim.team_lit(k_team),
    }
    out.update(tally_events(events, TALLOW))
    return {k: out[k] for k in METRICS}


def night_plan(split: str, nights: int) -> List[Dict[str, int]]:
    """The fixed list of (map_seed, keeper_eps) for an evaluation: the first `nights`
    seeds of the split, with keeper eps cycling through KEEPER_EPS_CYCLE by night index."""
    lo, hi = SPEC["seeds"][split]
    assert 1 <= nights <= hi - lo + 1, f"{split} has only {hi - lo + 1} seeds"
    return [{"map_seed": lo + k, "keeper_eps": KEEPER_EPS_CYCLE[k % len(KEEPER_EPS_CYCLE)]} for k in range(nights)]


def play_nights(policy: Policy, plan: Sequence[Dict[str, int]], districts: int = 1) -> Dict[str, np.ndarray]:
    """play_night over a plan; returns metric -> array of per-night values (plan order)."""
    rows = [play_night(p["map_seed"], policy, p["keeper_eps"], districts) for p in plan]
    return {m: np.array([r[m] for r in rows], dtype=np.float64) for m in METRICS}


# ---- statistics --------------------------------------------------------------
def iqm(x, axis: Optional[int] = None) -> Union[float, np.ndarray]:
    """Interquartile mean, defined exactly as rliable does it: scipy.stats.trim_mean(x, 0.25).

    Sort, drop int(0.25 * n) values from each end (floor, so for n < 4 nothing is
    dropped), and average the rest. With axis=None the input is flattened.
    """
    a = np.asarray(x, dtype=np.float64)
    if axis is None:
        a = a.reshape(-1)
        axis = 0
    a = np.sort(a, axis=axis)
    n = a.shape[axis]
    assert n > 0, "iqm of an empty sample"
    k = int(0.25 * n)
    kept = np.take(a, np.arange(k, n - k), axis=axis)
    m = kept.mean(axis=axis)
    return float(m) if np.ndim(m) == 0 else m


def _mean(x, axis: Optional[int] = None):
    m = np.asarray(x, dtype=np.float64).mean(axis=axis)
    return float(m) if np.ndim(m) == 0 else m


STATS: Dict[str, Callable] = {"mean": _mean, "iqm": iqm}
Stat = Union[str, Callable]


def _stat_fn(stat: Stat) -> Callable:
    return STATS[stat] if isinstance(stat, str) else stat


def _rowwise(stat: Stat, samples: np.ndarray) -> np.ndarray:
    """stat applied to every row of a (n_boot, n) matrix. Named stats are vectorised."""
    if isinstance(stat, str):
        return np.asarray(STATS[stat](samples, axis=1), dtype=np.float64)
    return np.array([stat(row) for row in samples], dtype=np.float64)


def bootstrap_ci(x, stat: Stat = "iqm", n_boot: int = 2000, seed: int = 0, alpha: float = 0.05) -> Dict[str, float]:
    """Percentile bootstrap CI of stat(x).

    Draw n_boot resamples of x (size n, with replacement) using
    numpy Generator(PCG64(seed)); the CI is the (alpha/2, 1 - alpha/2) quantiles
    (numpy's default linear interpolation) of the resampled statistics.
    Returns {"point", "lo", "hi"} where point is stat on the original sample.
    """
    a = np.asarray(x, dtype=np.float64).reshape(-1)
    n = a.shape[0]
    assert n > 0, "bootstrap of an empty sample"
    rng = np.random.Generator(np.random.PCG64(seed))
    idx = rng.integers(0, n, size=(n_boot, n))
    boots = _rowwise(stat, a[idx])
    lo, hi = np.quantile(boots, [alpha / 2, 1 - alpha / 2])
    return {"point": float(_stat_fn(stat)(a)), "lo": float(lo), "hi": float(hi)}


def paired_diff_ci(a, b, stat: Stat = "mean", n_boot: int = 2000, seed: int = 0, alpha: float = 0.05) -> Dict[str, float]:
    """Paired per-seed difference d = a - b (a and b from identical map seeds and keeper eps,
    in the same order), with a percentile bootstrap CI of stat(d) that resamples seeds,
    keeping each pair together. Also reports the fraction of seeds where a > b, a < b.
    """
    a = np.asarray(a, dtype=np.float64).reshape(-1)
    b = np.asarray(b, dtype=np.float64).reshape(-1)
    assert a.shape == b.shape, "paired samples must have the same length"
    d = a - b
    ci = bootstrap_ci(d, stat, n_boot, seed, alpha)
    return {**ci, "frac_better": float(np.mean(d > 0)), "frac_worse": float(np.mean(d < 0)), "n": int(d.shape[0])}


def stratified_bootstrap_ci(
    runs: Sequence, stat: Stat = "iqm", n_boot: int = 2000, seed: int = 0, alpha: float = 0.05
) -> Dict[str, float]:
    """Aggregate over training runs (seeds) with a stratified bootstrap.

    `runs` holds one 1-D array of per-night values per training run. The point
    estimate is stat over all nights of all runs pooled. Each bootstrap replicate
    resamples nights with replacement *within each run* (every run keeps its own
    sample size, so each run keeps its weight), pools the resampled nights and
    applies stat; the CI is the percentile interval. This is rliable's
    StratifiedBootstrap with runs as the strata.

    The interval reflects night-to-night (map seed) variability given these
    trained runs. With only a handful of runs it does not resample the runs
    themselves, so run-to-run spread must be read from the per-run numbers,
    which results.json always reports alongside.
    """
    arrays = [np.asarray(r, dtype=np.float64).reshape(-1) for r in runs]
    assert arrays and all(r.shape[0] > 0 for r in arrays), "need at least one non-empty run"
    rng = np.random.Generator(np.random.PCG64(seed))
    parts = [r[rng.integers(0, r.shape[0], size=(n_boot, r.shape[0]))] for r in arrays]
    boots = _rowwise(stat, np.concatenate(parts, axis=1))
    lo, hi = np.quantile(boots, [alpha / 2, 1 - alpha / 2])
    return {"point": float(_stat_fn(stat)(np.concatenate(arrays))), "lo": float(lo), "hi": float(hi)}


def summarize(x, n_boot: int = 2000, seed: int = 0, alpha: float = 0.05) -> Dict[str, object]:
    """Mean and IQM of a per-night sample, each with its percentile bootstrap CI."""
    m = bootstrap_ci(x, "mean", n_boot, seed, alpha)
    q = bootstrap_ci(x, "iqm", n_boot, seed, alpha)
    return {"mean": m["point"], "mean_ci95": [m["lo"], m["hi"]], "iqm": q["point"], "iqm_ci95": [q["lo"], q["hi"]], "n": int(np.size(x))}


__all__ = [
    "KEEPER",
    "KEEPER_EPS_CYCLE",
    "METRICS",
    "NetPolicy",
    "RandomLighter",
    "RandomPolicy",
    "ScriptedLighter",
    "ScriptedPolicy",
    "TALLOW",
    "bootstrap_ci",
    "iqm",
    "night_plan",
    "paired_diff_ci",
    "play_night",
    "play_nights",
    "stratified_bootstrap_ci",
    "summarize",
    "tally_events",
]
