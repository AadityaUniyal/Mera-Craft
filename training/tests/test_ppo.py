"""PPO trainer: GAE against a slow reference, a tiny smoke run, and determinism."""

from __future__ import annotations

import csv
import json
import warnings

import numpy as np
import pytest
import torch

from lanternfall.v2.model import TENSORS, load_weights
from lanternfall.v2.obs import OBS_DIM
from lanternfall.v2.model import PolicyNet
from lanternfall.v2.ppo import PPOConfig, compute_gae, evaluate, selection_key, train, validation_seeds


def slow_gae(rewards, values, dones, last_value, last_done, gamma, lam):
    """Direct definition: A_t = sum_k (gamma*lam)^k delta_{t+k}, stopping at the episode end.

    Uses the same `dones` convention as compute_gae: dones[t] = obs[t] starts a new episode.
    """
    T, N = rewards.shape
    nv = np.concatenate([values, last_value[None]], axis=0)  # value of obs[t+1]
    starts = np.concatenate([dones, last_done[None]], axis=0)  # obs[t+1] starts a new episode
    adv = np.zeros((T, N))
    for n in range(N):
        for t in range(T):
            total, coef = 0.0, 1.0
            for k in range(t, T):
                ended = starts[k + 1, n] > 0
                delta = rewards[k, n] + (0.0 if ended else gamma * nv[k + 1, n]) - values[k, n]
                total += coef * delta
                if ended:
                    break
                coef *= gamma * lam
            adv[t, n] = total
    return adv, adv + values


@pytest.mark.parametrize("seed", [0, 1, 2])
def test_gae_matches_reference(seed):
    rng = np.random.default_rng(seed)
    T, N = 13, 3
    rewards = rng.normal(size=(T, N)).astype(np.float32)
    values = rng.normal(size=(T, N)).astype(np.float32)
    dones = (rng.random((T, N)) < 0.2).astype(np.float32)
    dones[5, 0] = 1.0  # at least one boundary mid-rollout
    last_value = rng.normal(size=N).astype(np.float32)
    last_done = np.array([1.0, 0.0, 0.0], dtype=np.float32)  # rollout ends exactly on a boundary for env 0
    adv, ret = compute_gae(rewards, values, dones, last_value, last_done, 0.99, 0.9)
    ref_adv, ref_ret = slow_gae(rewards, values, dones, last_value, last_done, 0.99, 0.9)
    np.testing.assert_allclose(adv, ref_adv, rtol=1e-5, atol=1e-5)
    np.testing.assert_allclose(ret, ref_ret, rtol=1e-5, atol=1e-5)


def test_gae_lambda_one_no_dones_is_discounted_return_minus_value():
    r = np.array([[1.0], [2.0], [3.0]], dtype=np.float32)
    v = np.array([[0.5], [0.25], [0.125]], dtype=np.float32)
    adv, ret = compute_gae(r, v, np.zeros_like(r), np.array([4.0], np.float32), np.array([0.0], np.float32), 0.5, 1.0)
    expect = np.array([1 + 0.5 * 2 + 0.25 * 3 + 0.125 * 4, 2 + 0.5 * 3 + 0.25 * 4, 3 + 0.5 * 4])
    np.testing.assert_allclose(ret[:, 0], expect, rtol=1e-6)
    np.testing.assert_allclose(adv[:, 0], expect - v[:, 0], rtol=1e-6)


def _tiny(seed: int, eval_nights: int = 0) -> PPOConfig:
    return PPOConfig(seed=seed, total_steps=256, num_envs=2, num_steps=32, update_epochs=2, num_minibatches=2,
                     torch_threads=1, eval_every=128 if eval_nights else 0, eval_nights=eval_nights, async_envs=False)


def test_smoke_train_writes_outputs(tmp_path):
    summary = train(_tiny(3, eval_nights=1), tmp_path, progress=False)
    assert summary["global_step"] == 256
    for name in ("config.json", "train_log.csv", "last.json", "best.json", "last.pt"):
        assert (tmp_path / name).exists(), name
    rows = list(csv.DictReader(open(tmp_path / "train_log.csv", encoding="utf-8")))
    train_rows = [r for r in rows if r["kind"] == "train"]
    val_rows = [r for r in rows if r["kind"] == "val"]
    assert len(train_rows) == 4 and int(train_rows[-1]["global_step"]) == 256
    assert [int(r["global_step"]) for r in val_rows] == [0, 128, 256]  # untrained baseline, then every 128
    assert all(r["sval_return"] != "" and r["val_return"] != "" for r in val_rows)
    net = load_weights(tmp_path / "last.json")
    obs = torch.zeros(4, OBS_DIM)
    logits, value = net(obs)
    assert logits.shape == (4, 8) and value.shape == (4,)
    best = json.loads((tmp_path / "best.json").read_text(encoding="utf-8"))
    assert best["meta"]["seed"] == 3 and "val_diff" in best["meta"]["val"]
    best_step = best["meta"]["step"]
    by_step = {int(r["global_step"]): r for r in val_rows}
    assert selection_key({k: float(v) for k, v in by_step[best_step].items() if k.startswith(("val_", "sval_"))}) == max(
        selection_key({k: float(v) for k, v in r.items() if k.startswith(("val_", "sval_"))}) for r in val_rows)


def test_same_seed_same_weights(tmp_path):
    def run(seed: int, name: str) -> dict:
        train(_tiny(seed), tmp_path / name, progress=False)
        return load_weights(tmp_path / name / "last.json").state_dict()

    sa, sb, sc = run(7, "a"), run(7, "b"), run(8, "c")
    assert all(torch.equal(sa[k], sb[k]) for k in TENSORS)
    assert not all(torch.equal(sa[k], sc[k]) for k in TENSORS)


def test_sampled_eval_is_reproducible_and_leaves_global_rng_alone():
    torch.manual_seed(0)
    net = PolicyNet()
    seeds = validation_seeds(1)
    state = torch.get_rng_state()
    a = evaluate(net, seeds, sample_seed=5, prefix="sval")
    b = evaluate(net, seeds, sample_seed=5, prefix="sval")
    assert a == b and set(a) >= {"sval_diff", "sval_tallow", "sval_return"}
    assert torch.equal(state, torch.get_rng_state())


def test_resume_bookkeeping(tmp_path):
    def rows():
        return list(csv.DictReader(open(tmp_path / "train_log.csv", encoding="utf-8")))

    train(_tiny(4, eval_nights=1), tmp_path, progress=False)
    first = rows()
    eps_before = int([r for r in first if r["kind"] == "train"][-1]["episodes"])
    # (a) resuming a finished run appends nothing (no duplicate final validation row).
    train(_tiny(4, eval_nights=1), tmp_path, resume=True, progress=False)
    assert rows() == first
    # (b) extending the run keeps the LR decreasing; (c) the episode counter carries over.
    longer = PPOConfig(**{**_tiny(4, eval_nights=1).__dict__, "total_steps": 512})
    with warnings.catch_warnings(record=True) as caught:
        warnings.simplefilter("always")
        train(longer, tmp_path, resume=True, progress=False)
    assert not [w for w in caught if "changed config fields" in str(w.message)]  # total_steps may change freely
    tr = [r for r in rows() if r["kind"] == "train"]
    lrs = [float(r["lr"]) for r in tr]
    assert len(tr) == 8 and all(x > y for x, y in zip(lrs, lrs[1:])), lrs
    assert all(int(r["episodes"]) >= eps_before for r in tr[4:])
    assert [int(r["global_step"]) for r in rows() if r["kind"] == "val"] == [0, 128, 256, 384, 512]

