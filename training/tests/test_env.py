"""Environment correctness tests (run: python -m pytest training/tests -q)."""

from __future__ import annotations

import sys
from pathlib import Path

import numpy as np
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from gymnasium.utils.env_checker import check_env  # noqa: E402

from lanternfall import OBS_DIM, LanternfallEnv, ScriptedBrain, Sim, generate_map, map_hash, observe  # noqa: E402
from lanternfall.brains import RandomBrain  # noqa: E402
from lanternfall.sim import SPEC, INF, bfs, walkable  # noqa: E402


def play(seed: int, coop: bool) -> tuple:
    sim = Sim(seed, coop=coop)
    k, a = ScriptedBrain(seed, 0, 10), RandomBrain(seed, 1)
    while not sim.done:
        sim.step([k.act(sim, 0), a.act(sim, 1)])
    return sim.state_hash(), sim.team_score(0)


def test_same_seed_is_deterministic():
    assert play(5, False) == play(5, False)
    assert play(5, True) == play(5, True)


def test_different_seeds_give_different_maps():
    hashes = {map_hash(generate_map(s)) for s in range(200)}
    assert len(hashes) == 200


def test_every_map_is_playable():
    for seed in range(300):
        m = generate_map(seed)
        assert len(m.lanterns) >= 3, seed
        assert len(m.carts) >= 2, seed
        reach = bfs(tuple(SPEC["mapgen"]["spawn_keeper"]), lambda x, y: walkable(m.grid, x, y))
        ax, ay = SPEC["mapgen"]["spawn_agent"]
        assert reach[ay][ax] < INF, f"agent spawn unreachable on seed {seed}"


def test_seed_ranges_are_disjoint():
    r = SPEC["seeds"]
    assert r["train"][1] < r["validation"][0] <= r["validation"][1] < r["test"][0]


def test_reset_does_not_leak_state():
    env = LanternfallEnv()
    obs1, _ = env.reset(seed=11)
    for _ in range(300):
        env.step(env.action_space.sample())
    obs2, _ = env.reset(seed=11)
    np.testing.assert_array_equal(obs1, obs2)
    assert env.sim.tick == 0 and env.sim.shades == []


def test_observation_shape_and_bounds():
    for seed in range(20):
        sim = Sim(seed, coop=seed % 2 == 1)
        k, a = ScriptedBrain(seed, 0, 20), RandomBrain(seed, 1)
        while not sim.done:
            for i in range(2):
                o = observe(sim, i)
                assert o.shape == (OBS_DIM,) and o.dtype == np.float32
                assert np.all(o >= -1.0) and np.all(o <= 1.0)
            sim.step([k.act(sim, 0), a.act(sim, 1)])


def test_episode_length_matches_night():
    env = LanternfallEnv(coop=True)
    env.reset(seed=3)
    steps, done = 0, False
    while not done:
        _, _, done, truncated, info = env.step(0)
        steps += 1
        assert not truncated
    assert steps == SPEC["ticks_per_night"]
    assert "agent_score" in info


def test_coop_rewards_are_shared():
    sim = Sim(9, coop=True)
    k, a = ScriptedBrain(9, 0), ScriptedBrain(9, 1)
    while not sim.done:
        res = sim.step([k.act(sim, 0), a.act(sim, 1)])
        assert res.rewards[0] == res.rewards[1]


def test_scripted_beats_random():
    """Sanity check for the baseline ladder: the scripted brain must clearly beat random."""
    scripted, random = 0, 0
    for seed in range(10):
        for brain_cls, bucket in ((ScriptedBrain, "s"), (RandomBrain, "r")):
            sim = Sim(seed, coop=False)
            k, a = ScriptedBrain(seed, 0, 30), brain_cls(seed, 1)
            while not sim.done:
                sim.step([k.act(sim, 0), a.act(sim, 1)])
            if bucket == "s":
                scripted += sim.team_score(1)
            else:
                random += sim.team_score(1)
    assert scripted > random


@pytest.mark.parametrize("coop", [False, True])
def test_gymnasium_api(coop):
    check_env(LanternfallEnv(coop=coop), skip_render_check=True)
