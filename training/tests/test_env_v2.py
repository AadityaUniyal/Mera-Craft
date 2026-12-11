"""Sim v2 invariants (docs/SIM_SPEC_V2.md). Python is the reference; TS parity is checked from golden files."""

from __future__ import annotations

import numpy as np
import pytest

from lanternfall.sim import INF
from lanternfall.v2 import OBS_DIM, Cast, Sim, generate_world, observe, world_hash
from lanternfall.v2.env import LanternfallV2Env
from lanternfall.v2.sim import (
    LADDER,
    RAMP,
    ROOF,
    SPEC,
    STREET,
    TYPES,
    WALKABLE,
    bfs_multi,
    move_masks,
)


@pytest.mark.parametrize("districts", [1, 2, 3])
def test_world_is_deterministic(districts):
    a = generate_world(7, districts)
    b = generate_world(7, districts)
    assert world_hash(a) == world_hash(b)
    assert world_hash(a) != world_hash(generate_world(8, districts))
    assert a.size == 24 * districts


def test_three_by_three_has_hub_in_the_centre_and_every_type_once():
    for seed in range(20):
        w = generate_world(seed, 3)
        assert w.types[4] == "hub"
        assert sorted(w.types) == sorted(TYPES)


@pytest.mark.parametrize("seed", range(12))
def test_every_lantern_and_cart_is_reachable_and_carts_are_on_the_street(seed):
    for d in (1, 2):
        w = generate_world(seed, d)
        reach = bfs_multi(w.size, [w.lighter_spawns[0]], move_masks(w.grid, w.height, w.size, False))
        for l in w.lanterns:
            assert reach[l.y][l.x] < INF
        for c in w.carts:
            assert reach[c.y][c.x] < INF
            assert w.height[c.y][c.x] == STREET
        for x, y in w.lighter_spawns + w.shade_spawns + [w.thief_spawn, w.merchant_spawn]:
            assert w.grid[y][x] in WALKABLE


def test_roofs_need_a_connector_and_shades_cannot_climb_ladders():
    for seed in range(40):
        w = generate_world(seed, 1, layout=["rooftops"])
        lm = move_masks(w.grid, w.height, w.size, shade=False)
        sm = move_masks(w.grid, w.height, w.size, shade=True)
        for y in range(w.size):
            for x in range(w.size):
                for d, (dx, dy) in enumerate(((0, -1), (0, 1), (1, 0), (-1, 0))):
                    nx, ny = x + dx, y + dy
                    if not (0 <= nx < w.size and 0 <= ny < w.size):
                        continue
                    if lm[y][x][d] and w.height[y][x] != w.height[ny][nx]:
                        assert w.grid[y][x] in (RAMP, LADDER) or w.grid[ny][nx] in (RAMP, LADDER)
                    if sm[y][x][d]:
                        assert w.grid[ny][nx] != LADDER
                        if w.height[y][x] != w.height[ny][nx]:
                            assert RAMP in (w.grid[y][x], w.grid[ny][nx])
        assert any(h == ROOF for row in w.height for h in row)


@pytest.mark.parametrize("districts,teams", [(1, (0, 1)), (1, (0, 0)), (2, (0, 1)), (3, (0, 0, 0, 0))])
def test_full_night_with_scripted_cast_is_deterministic(districts, teams):
    hashes = []
    for _ in range(2):
        s = Sim(11, districts, teams)
        cast = Cast(s, 11, [20] * len(teams))
        hs = []
        while not s.done:
            s.step(*cast.actions(s))
            hs.append(s.state_hash())
        hashes.append(hs)
        assert len(hs) == SPEC["ticks_per_night"]
    assert hashes[0] == hashes[1]


def test_shade_count_follows_schedule_times_districts():
    s = Sim(3, 2, (0, 1))
    cast = Cast(s, 3)
    counts = {}
    while not s.done:
        s.step(*cast.actions(s))
        counts[s.tick] = len(s.shades)
    assert counts[59] == 0 and counts[60] == 2 and counts[300] == 4 and counts[600] == 6


def test_dim_lanterns_can_be_drained_but_bright_ones_keep_shades_off():
    s = Sim(5, 1, (0, 1))
    l = s.lanterns[0]
    l.owner, l.light = 0, 6
    lit = s.lit_grid()
    assert lit[l.y][l.x] and lit[l.y][l.x - 1]  # bright: radius 1
    l.light = 2
    lit = s.lit_grid()
    assert lit[l.y][l.x] and not lit[l.y][l.x - 1]  # dim: own cell only


def test_thief_steals_only_from_a_lone_lighter_and_can_be_scared():
    s = Sim(9, 1, (0, 0), merchant=False)
    a, b = s.lighters
    th = s.thief
    # put lighter a next to the thief, far from lighter b
    th.x, th.y = a.x + 1, a.y
    a.carry = 2
    b.x, b.y = a.x + 10, a.y + 10
    s.step([0, 0], [], 5, 0)
    assert a.carry == 1 and th.carry == 1
    # b comes close: a is no longer alone
    b.x, b.y = a.x, a.y + 1
    s.step([0, 0], [], 5, 0)
    assert a.carry == 1 and th.carry == 1
    # a scares the thief and gets the ember back; the thief phase of the same tick
    # already counts one stun tick down (step order: lighters, then thief)
    s.step([5, 0], [], 0, 0)
    assert th.carry == 0 and th.stun == SPEC["thief"]["stun_ticks"] - 1 and a.carry == 2


def test_buying_and_using_a_bell_creates_a_lure():
    s = Sim(4, 1, (0, 1), thief=False)
    m = s.merchant
    lt = s.lighters[0]
    m.offer, m.price = 2, SPEC["tools"]["price"][2]  # bell
    lt.x, lt.y = m.x, m.y
    lt.carry = 3
    s.step([5, 0])
    assert lt.tool == 2 and lt.carry == 3 - m.price and m.sales == m.price
    s.step([6, 0])
    assert lt.tool == 0 and len(s.lures) == 1


def test_observation_shape_range_and_roles():
    s = Sim(2, 1, (0, 1))
    cast = Cast(s, 2)
    while s.tick < 320:
        s.step(*cast.actions(s))
    for role, idx in [("lighter", 0), ("lighter", 1), ("shade", 0), ("thief", 0), ("merchant", 0)]:
        o = observe(s, role, idx)
        assert o.shape == (OBS_DIM,) and o.dtype == np.float32
        assert np.all(o >= -1.0) and np.all(o <= 1.0)
        role_onehot = o[18 * 121 + 11 : 18 * 121 + 15]
        assert role_onehot.sum() == 1.0


def test_gym_env_runs_a_night_and_reports_scores():
    env = LanternfallV2Env(districts=1)
    obs, info = env.reset(seed=0)
    assert obs.shape == (OBS_DIM,)
    total, steps, done = 0.0, 0, False
    while not done:
        obs, r, done, trunc, info = env.step(env.action_space.sample())
        total += r
        steps += 1
    assert steps == SPEC["ticks_per_night"]
    assert "agent_team_score" in info
