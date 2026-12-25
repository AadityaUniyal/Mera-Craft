"""Shade team env (shade_env.py) and MAPPO (mappo.py). Uses scripted Keeper members only, so it needs no
trained weights (the Tallow nets in the Keeper population live in the git-ignored training/runs/)."""

from __future__ import annotations

import numpy as np
import pytest
import torch

from lanternfall.v2.brains import Cast
from lanternfall.v2.mappo import CriticNet, MAPPOConfig, NetShades, train, validation_plan
from lanternfall.v2.model import PolicyNet, export_weights, load_weights
from lanternfall.v2.obs import OBS_DIM
from lanternfall.v2.shade_env import (
    HELDOUT_POPULATION, MOVE_EVERY, POPULATIONS, SHADE_ACTIONS, TEAMS, TRAIN_POPULATION, Member, RandomShades,
    ScriptedShades, ShadeNight, ShadeTeamEnv, max_shades, play_night, split_obs, state_dim,
)
from lanternfall.v2.sim import Sim

SCRIPTED = Member("scripted-eps20", "scripted", 20)


@pytest.mark.parametrize("seed,member_eps,keeper_eps", [(50000, 20, 20), (7, 0, 40)])
def test_scripted_controller_reproduces_a_fully_scripted_night(seed, member_eps, keeper_eps):
    """Asking the scripted Shade team only at decisions must not change anything: same final state as Cast."""
    night = ShadeNight(seed, Member("m", "scripted", member_eps), keeper_eps)
    ctrl = ScriptedShades(seed)
    pending = night.begin()
    while pending:
        _, pending = night.decide(ctrl(night))
    sim = Sim(seed, 1, TEAMS, True, True)
    cast = Cast(sim, seed, [keeper_eps, member_eps])
    while not sim.done:
        sim.step(*cast.actions(sim))
    assert night.sim.state_hash() == sim.state_hash()


def test_decisions_happen_only_when_a_shade_can_act_and_rewards_add_up():
    night = ShadeNight(50001, SCRIPTED, 20)
    total, pending = 0.0, night.begin()
    assert pending and night.sim.tick >= 60  # nothing to decide before the first spawn
    ctrl = RandomShades(50001)
    while pending:
        assert night.sim.tick % MOVE_EVERY == 0
        act = night.active()
        assert act.any()
        assert all((s.sated == 0) == bool(act[j]) for j, s in enumerate(night.sim.shades))
        r, pending = night.decide(ctrl(night))
        total += r
    assert night.sim.done
    assert total == pytest.approx(night.metrics["shade_reward"])
    assert night.metrics["decisions"] > 0


def test_flat_layout_round_trips():
    env = ShadeTeamEnv("scripted")
    flat, info = env.reset(seed=3)
    k = max_shades(1)
    assert flat.shape == (k * OBS_DIM + k + state_dim(1),) == env.observation_space.shape
    obs, act, st = split_obs(flat, k)
    night_obs, night_act = env.night.shade_obs()
    assert np.array_equal(obs, night_obs) and np.array_equal(act, night_act)
    assert np.array_equal(st, env.night.state())
    assert act.sum() >= 1
    assert np.all(obs[act == 0] == 0)


def test_env_is_deterministic_given_its_seed():
    def run(seed):
        env = ShadeTeamEnv("scripted")
        flat, info = env.reset(seed=seed)
        rng = np.random.default_rng(0)
        rets, done = 0.0, False
        while not done:
            flat, r, done, _, inf = env.step(rng.integers(0, SHADE_ACTIONS, size=env.k))
            rets += r
        return info, rets, inf

    assert run(11) == run(11)


def test_populations_are_disjoint_and_fixed():
    train_names = {m.name for m in TRAIN_POPULATION}
    held = {m.name for m in HELDOUT_POPULATION}
    assert not train_names & held
    train_paths = {m.path for m in TRAIN_POPULATION if m.kind == "net"}
    held_paths = {m.path for m in HELDOUT_POPULATION if m.kind == "net"}
    assert train_paths and held_paths and not train_paths & held_paths
    assert all(m.kind == "scripted" for m in POPULATIONS["scripted"])


def test_validation_plan_covers_every_member_and_eps():
    plan = validation_plan(27)
    assert {name for _, name, _ in plan} == {m.name for m in TRAIN_POPULATION}
    assert {eps for _, _, eps in plan} == {0, 20, 40}
    assert len({s for s, _, _ in plan}) == 27


def test_critic_and_shade_actor_shapes_and_export():
    c = CriticNet()
    v = c(torch.zeros(2, state_dim(1)))
    assert v.shape == (2,)
    net = PolicyNet(SHADE_ACTIONS)
    doc = export_weights(net, {"role": "shade"})
    assert doc["n_actions"] == 5 and doc["tensors"]["pi.weight"]["shape"] == [5, 256]
    back = load_weights(doc)
    x = torch.randn(3, OBS_DIM)
    assert torch.equal(back(x)[0], net(x)[0])


def test_net_shades_is_deterministic_per_map():
    torch.manual_seed(0)
    net = PolicyNet(SHADE_ACTIONS)
    a = play_night(NetShades(net, 50002), 50002, SCRIPTED, 0)
    b = play_night(NetShades(net, 50002), 50002, SCRIPTED, 0)
    assert a == b


@pytest.mark.parametrize("critic", ["central", "local"])
def test_mappo_smoke(tmp_path, critic):
    cfg = MAPPOConfig(critic=critic, total_steps=2 * 2 * 16, num_envs=2, num_steps=16, num_minibatches=2,
                      eval_every=0, async_envs=False, population="scripted", torch_threads=1)
    out = train(cfg, tmp_path / critic, progress=False)
    assert out["global_step"] == 64
    doc = (tmp_path / critic / "last.json").read_text(encoding="utf-8")
    assert '"n_actions": 5' in doc


def test_chase_labels_are_the_scripted_team_without_its_random_moves(monkeypatch):
    from lanternfall.v2 import bc_shades
    from lanternfall.v2.brains import ShadeTeam
    from lanternfall.v2.sim import SPEC

    monkeypatch.setitem(SPEC["shade"], "random_move_pct", 0)
    night = ShadeNight(50003, SCRIPTED, 20)
    team = ShadeTeam(50003)
    pending, n = night.begin(), 0
    while pending:
        a = team.act(night.sim)
        assert bc_shades.chase_labels(night.sim) == a
        _, pending = night.decide(a)
        n += 1
    assert n > 100


def test_shade_bc_night_is_deterministic_and_labelled():
    from lanternfall.v2 import bc_shades

    a = bc_shades.collect_night(5, 0, 20)  # member 0 is scripted, so no weights are needed
    b = bc_shades.collect_night(5, 0, 20)
    assert np.array_equal(a[0], b[0]) and np.array_equal(a[1], b[1])
    assert a[0].shape == (a[1].shape[0], OBS_DIM) and a[1].shape[0] > 0
    assert a[1].min() >= 0 and a[1].max() < SHADE_ACTIONS


def test_mappo_warm_start_and_critic_warmup_keep_the_actor(tmp_path):
    import json

    torch.manual_seed(3)
    init = PolicyNet(SHADE_ACTIONS)
    path = tmp_path / "init.json"
    path.write_text(json.dumps(export_weights(init)), encoding="utf-8")
    cfg = MAPPOConfig(critic="central", total_steps=2 * 16, num_envs=2, num_steps=16, num_minibatches=2, eval_every=0,
                      async_envs=False, population="scripted", torch_threads=1, init_weights=str(path),
                      value_warmup_updates=1)
    train(cfg, tmp_path / "run", progress=False)
    after = load_weights(tmp_path / "run" / "last.json")
    for (name, p0), (_, p1) in zip(init.named_parameters(), after.named_parameters()):
        assert torch.equal(p0, p1), name  # one update, all of it critic-only: the actor is untouched
