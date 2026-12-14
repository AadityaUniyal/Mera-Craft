"""Reward shaping (env.py) and behaviour cloning (bc.py)."""

from __future__ import annotations

import numpy as np
import pytest
import torch

from lanternfall.v2.bc import collect_night, train_bc
from lanternfall.v2.env import SHAPING_CAP, LanternfallV2Env
from lanternfall.v2.model import PolicyNet
from lanternfall.v2.sim import N_LIGHTER_ACTIONS


def _night(env: LanternfallV2Env, seed: int):
    env.reset(seed=seed, options={"map_seed": seed})
    phi0 = env.potential()
    rng = np.random.default_rng(seed)
    shaped = raw = 0.0
    done = False
    while not done:
        _, r, done, _, info = env.step(int(rng.integers(N_LIGHTER_ACTIONS)))
        shaped += r
        raw += info["raw_reward"]
    return phi0, shaped, raw


@pytest.mark.parametrize("seed", [0, 3])
def test_shaping_telescopes_to_minus_initial_potential(seed):
    # With gamma = 1 the shaping terms sum to phi(end) - phi(start) = -phi(start): potential-based shaping
    # adds no net reward over a night, so it cannot change which policy is best.
    phi0, shaped, raw = _night(LanternfallV2Env(shaping=1.0, shaping_gamma=1.0), seed)
    assert shaped - raw == pytest.approx(-phi0, abs=1e-9)


def test_no_shaping_means_raw_reward():
    _, shaped, raw = _night(LanternfallV2Env(), 5)
    assert shaped == raw


def test_potential_rises_by_one_cell_when_stepping_toward_a_cart():
    env = LanternfallV2Env(shaping=1.0)
    env.reset(seed=11, options={"map_seed": 11})
    sim = env.sim
    me = sim.lighters[env.agent]
    assert me.carry == 0
    before = env.potential()
    goals = tuple((c.x, c.y) for c in sim.carts if c.stock > 0)
    field = env._fields[goals]
    d0 = field[me.y][me.x]
    assert 1 <= d0 < SHAPING_CAP
    # find a neighbour one step closer and check phi there directly
    for dx, dy in ((0, -1), (0, 1), (1, 0), (-1, 0)):
        nx, ny = me.x + dx, me.y + dy
        if 0 <= nx < sim.size and 0 <= ny < sim.size and field[ny][nx] == d0 - 1:
            me.x, me.y = nx, ny
            assert env.potential() - before == pytest.approx(1 / SHAPING_CAP)
            return
    pytest.fail("no neighbour one step closer to a cart")


def test_collect_night_is_deterministic_and_labelled():
    a_obs, a_lab = collect_night(50000)
    b_obs, b_lab = collect_night(50000)
    assert np.array_equal(a_obs, b_obs) and np.array_equal(a_lab, b_lab)
    assert a_obs.shape[0] == a_lab.shape[0] > 0
    assert a_lab.min() >= 0 and a_lab.max() < N_LIGHTER_ACTIONS


def test_bc_learns_better_than_chance():
    parts = [collect_night(s) for s in (0, 1, 2)]
    X = np.concatenate([p[0] for p in parts])
    Y = np.concatenate([p[1] for p in parts])
    torch.manual_seed(0)
    net = PolicyNet()
    v_before = net.v.weight.detach().clone()
    # A smoke test: 3 nights is too little data for held-out accuracy to mean much, so check that BC fits its
    # training data clearly better than always predicting the commonest action. (The full runs report val_acc.)
    acc = train_bc(net, X, Y, epochs=20, seed=0)
    majority = np.bincount(Y).max() / len(Y)
    assert acc["train_acc"] > majority + 0.1
    assert torch.equal(net.v.weight, v_before)  # the value head is left for PPO
