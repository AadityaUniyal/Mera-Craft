"""Tallow evaluation protocol: statistics, nights, the scenario suite, and the net adapter."""

from __future__ import annotations

import json

import numpy as np
import pytest

from lanternfall.sim import INF, NEIGHBOURS
from lanternfall.v2 import Cast, Sim
from lanternfall.v2.evaluate import (
    METRICS,
    TALLOW,
    NetPolicy,
    RandomPolicy,
    ScriptedPolicy,
    bootstrap_ci,
    iqm,
    night_plan,
    paired_diff_ci,
    play_night,
    stratified_bootstrap_ci,
)
from lanternfall.v2.scenarios import CASES, CASES_BY_NAME, PASS_TOLERANCE, case_seeds, passes, run_case_once
from lanternfall.v2.sim import LADDER, SPEC, WALKABLE, bfs_multi


# ---- statistics ----------------------------------------------------------------
def test_iqm_known_values():
    assert iqm([1, 2, 3, 4, 5, 6, 7, 8]) == pytest.approx(4.5)  # drop 2 per end, mean of 3..6
    assert iqm([1, 2, 3, 4, 100]) == pytest.approx(3.0)  # int(1.25) = 1 per end
    assert iqm([5, 1, 9]) == pytest.approx(5.0)  # n < 4: nothing dropped
    assert iqm([7]) == pytest.approx(7.0)
    assert iqm(np.arange(12)) == pytest.approx(5.5)  # keep 3..8
    rows = np.array([[1, 2, 3, 4, 5, 6, 7, 8], [8, 7, 6, 5, 4, 3, 2, 100]], dtype=float)
    assert np.allclose(iqm(rows, axis=1), [4.5, 5.5])


def test_iqm_matches_scipy_trim_mean():
    stats = pytest.importorskip("scipy.stats")
    rng = np.random.default_rng(3)
    for n in list(range(1, 30)) + [101, 200, 1000]:
        x = rng.normal(size=n) * 10
        assert iqm(x) == pytest.approx(float(stats.trim_mean(x, 0.25)), abs=1e-12)


def test_bootstrap_is_deterministic_and_seeded():
    x = np.random.default_rng(1).normal(size=60)
    a = bootstrap_ci(x, "iqm", n_boot=500, seed=7)
    assert a == bootstrap_ci(x, "iqm", n_boot=500, seed=7)
    assert a != bootstrap_ci(x, "iqm", n_boot=500, seed=8)
    assert a["lo"] <= a["point"] <= a["hi"]
    # a callable stat takes the slow path and must agree with the vectorised one
    b = bootstrap_ci(x, lambda r: float(np.mean(r)), n_boot=300, seed=2)
    c = bootstrap_ci(x, "mean", n_boot=300, seed=2)
    assert b == pytest.approx(c)


def test_bootstrap_coverage_sanity():
    """Percentile CI of the mean of N(0, 1) samples (n = 50) should cover 0 about 95% of the time."""
    rng = np.random.default_rng(11)
    trials = 200
    hits = sum(
        (lambda ci: ci["lo"] <= 0.0 <= ci["hi"])(bootstrap_ci(rng.normal(size=50), "mean", n_boot=400, seed=t))
        for t in range(trials)
    )
    assert 0.88 <= hits / trials <= 0.99


def test_paired_and_stratified():
    x = np.arange(20, dtype=float)
    z = paired_diff_ci(x, x, n_boot=200)
    assert z["point"] == z["lo"] == z["hi"] == 0.0 and z["frac_better"] == 0.0
    p = paired_diff_ci(x + 1, x, n_boot=200)
    assert p["point"] == p["lo"] == p["hi"] == 1.0 and p["frac_better"] == 1.0
    # one stratum is an ordinary bootstrap with the same generator draws
    y = np.random.default_rng(4).normal(size=40)
    assert stratified_bootstrap_ci([y], "iqm", n_boot=300, seed=5) == bootstrap_ci(y, "iqm", n_boot=300, seed=5)
    s = stratified_bootstrap_ci([y, y + 3.0], "mean", n_boot=300, seed=5)
    assert s["point"] == pytest.approx(float(np.mean(y)) + 1.5)
    assert s["lo"] < s["point"] < s["hi"]


def test_night_plan_is_fixed():
    plan = night_plan("validation", 7)
    assert [p["map_seed"] for p in plan] == list(range(50000, 50007))
    assert [p["keeper_eps"] for p in plan] == [0, 20, 40, 0, 20, 40, 0]
    assert night_plan("test", 2)[0]["map_seed"] == SPEC["seeds"]["test"][0]


# ---- nights ------------------------------------------------------------------
def test_play_night_is_deterministic_and_matches_cast():
    a = play_night(50003, ScriptedPolicy(), 20)
    b = play_night(50003, ScriptedPolicy(), 20)
    assert a == b and tuple(a) == METRICS
    assert a["diff"] == a["tallow_score"] - a["keeper_score"]
    assert a["win"] == int(a["diff"] > 0) and a["draw"] == int(a["diff"] == 0)
    # the scripted adapter as Tallow is exactly Cast driving lighter 1 with eps 0
    sim = Sim(50003, 1, (0, 1))
    cast = Cast(sim, 50003, [20, 0])
    while not sim.done:
        sim.step(*cast.actions(sim))
    assert (a["tallow_score"], a["keeper_score"]) == (sim.team_score(1), sim.team_score(0))
    assert a["tallow_lit_at_dawn"] == sim.team_lit(1)


def test_random_policy_night_is_deterministic():
    assert play_night(50001, RandomPolicy(), 40) == play_night(50001, RandomPolicy(), 40)


def test_net_policy_runs_a_night(tmp_path):
    torch = pytest.importorskip("torch")
    from lanternfall.v2.model import PolicyNet, export_weights

    torch.manual_seed(0)
    net = PolicyNet()
    path = tmp_path / "w.json"
    path.write_text(json.dumps(export_weights(net, {"note": "test"})), encoding="utf-8")
    pol, pol_file = NetPolicy(net), NetPolicy(str(path))
    sim = Sim(50002, 1, (0, 1))
    pol.reset(50002, TALLOW)
    pol_file.reset(50002, TALLOW)
    a = pol.act(sim, TALLOW)
    assert 0 <= a < 8 and a == pol_file.act(sim, TALLOW)
    r = play_night(50002, pol, 0)
    assert set(r) == set(METRICS) and r == play_night(50002, NetPolicy(net), 0)


# ---- scenarios -----------------------------------------------------------------
def _check_valid(case, seed):
    setup = case.build(seed)
    assert setup is not None
    sim = setup.sim
    me = sim.lighters[TALLOW]
    reach = bfs_multi(sim.size, [sim.world.lighter_spawns[0]], sim.lmask)
    assert sim.grid[me.y][me.x] in WALKABLE and reach[me.y][me.x] < INF, case.name
    assert 0 <= me.carry <= SPEC["max_carry"]
    others = [(lt.x, lt.y) for i, lt in enumerate(sim.lighters) if i != TALLOW]
    if sim.thief is not None:
        others.append((sim.thief.x, sim.thief.y))
    if sim.merchant is not None:
        others.append((sim.merchant.x, sim.merchant.y))
    assert (me.x, me.y) not in others, case.name
    lit = sim.lit_grid()
    for s in sim.shades:
        assert sim.grid[s.y][s.x] in WALKABLE and sim.grid[s.y][s.x] != LADDER and not lit[s.y][s.x], case.name
        assert (s.x, s.y) != (me.x, me.y)
    for l in sim.lanterns:
        assert 0 <= l.light <= SPEC["lantern"]["max_light"] and (l.owner == -1) == (l.light == 0)
    # deterministic construction
    assert case.build(seed).sim.state_hash() == sim.state_hash()


@pytest.mark.parametrize("case", CASES, ids=[c.name for c in CASES])
def test_case_builds_valid_states_and_scripted_run_is_deterministic(case):
    seeds = case_seeds(case, "validation", 3)
    assert len(seeds) == 3 and seeds == sorted(seeds) and seeds[0] >= SPEC["seeds"]["validation"][0]
    for seed in seeds:
        _check_valid(case, seed)
    for seed in seeds[:2]:
        assert run_case_once(case, seed, ScriptedPolicy()) == run_case_once(case, seed, ScriptedPolicy())


def test_shade_between_cart_shade_blocks_every_short_route():
    case = CASES_BY_NAME["shade_between_cart"]
    for seed in case_seeds(case, "validation", 3):
        setup = case.build(seed)
        sim, me, s = setup.sim, setup.sim.lighters[TALLOW], setup.sim.shades[-1]
        lit = sim.lit_grid()
        d = bfs_multi(sim.size, [(me.x, me.y)], sim.lmask)
        dk = min(d[c.y][c.x] for c in sim.carts if c.stock > 0)
        zone = [[False] * sim.size for _ in range(sim.size)]
        for dx, dy in [(0, 0)] + list(NEIGHBOURS):
            x, y = s.x + dx, s.y + dy
            if 0 <= x < sim.size and 0 <= y < sim.size and not lit[y][x]:
                zone[y][x] = True
        avoid = bfs_multi(sim.size, [(me.x, me.y)], sim.lmask, zone)
        assert all(avoid[c.y][c.x] > dk for c in sim.carts if c.stock > 0), seed


def test_feed_dying_lantern_scores_tallows_feeding_not_the_end_state():
    case = CASES_BY_NAME["feed_dying_lantern"]
    seed = case_seeds(case, "validation", 1)[0]
    # staying put never feeds the lantern; the scripted Tallow does
    assert not run_case_once(case, seed, _StayPolicy())
    assert run_case_once(case, seed, ScriptedPolicy())
    # the rule reads only what the watcher recorded, never the lantern's final state
    setup = case.build(seed)
    assert not case.success(setup, [{"type": "deposit", "lighter": TALLOW}])
    setup.ctx["fed"] = True
    setup.sim.lanterns[setup.ctx["lantern"]].light = 0
    assert case.success(setup, [])


class _StayPolicy:
    def reset(self, map_seed: int, i: int) -> None:
        pass

    def act(self, sim, i: int) -> int:
        return 0


def test_suite_shape_and_pass_rule():
    assert 10 <= len(CASES) <= 12 and len({c.name for c in CASES}) == len(CASES)
    assert passes(0.80, 0.84, 0.99)  # within the tolerance of the baseline
    assert not passes(0.70, 0.80, 0.90)
    assert passes(0.70, 1.00, 0.70)  # absolute threshold met
    assert PASS_TOLERANCE == 0.05
