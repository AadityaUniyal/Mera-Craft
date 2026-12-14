# Training Tallow (Week 4)

This file covers how Tallow, the rival moth, was trained in Week 4, what worked, what did not, and how it scores.
Every test number below is copied from [`eval/results.json`](../eval/results.json), which only
`training/scripts/eval_tallow.py` writes. Validation and pilot numbers are marked as such.

## The task

- **World:** sim v2 ([SIM_SPEC_V2](SIM_SPEC_V2.md)), one 24×24 district, one night per episode.
- **Players:** Tallow is lighter 1 on team 1 and is the learner. The opponent is lighter 0 on team 0, a stand-in for a
  human Keeper: the scripted brain, acting at random with probability ε. In training ε is drawn from 0–40% per night.
  At test time it cycles through 0, 20 and 40%.
- **Observation:** an 18-channel 11×11 egocentric patch plus 29 other values (20 scalars and a 9-value far
  vector), 2,207 values in all.
- **Actions:** 8 discrete actions.
- **Reward:** the sim's lighter reward for Tallow's team ([SIM_SPEC_V2](SIM_SPEC_V2.md) "Scores and rewards"):
  - +0.1 per pickup, +1 per deposit or douse, +0.5 per scare;
  - −0.3 per ember lost or stolen;
  - +2 per own lit lantern at dawn.

  The Keeper's score does not enter the reward. The evaluation reports the score difference separately.
- **Splits:** map seeds 0–49,999 for training, 50,000–50,999 for validation (checkpoint selection only),
  100,000–100,999 for test. The test split was run once, after training ended.

## Network

`training/lanternfall/v2/model.py`, architecture id `conv2-fc1-v1`:

- **Convolutions:** conv 3×3 (18→16), then conv 3×3 stride 2 (16→32), giving 6×6×32.
- **Head:** the convolution output is flattened and joined with the 29 scalars, then fc 256, ReLU.
- **Outputs:** a policy head (8 actions) and a value head.
- **Size:** 312,153 parameters, about 0.8M multiply-adds per step.

The weights export to JSON (float32, base64). `apps/web/lib/policy/net.ts` runs the same forward pass in the
browser. CI checks it against PyTorch on 16 golden cases (`shared/golden/policy`; maximum error 0 in float32).

## What was tried, in order

1. **Pure PPO from scratch** (pilot, 300k steps): did not learn. Tallow scored 0 on validation.
   - **Why:** a night is 900 ticks, and scoring needs a chain of actions: reach a cart, pick up (+0.1), walk to a
     lantern, feed it (+1). Rewards are rare, and a random policy almost never completes the chain.
2. **Potential-based shaping** (Ng, Harada and Russell, 1999), during training only.
   - **The potential:** minus the BFS distance to the next goal (capped at 40), plus a fixed extra leg of 12 cells
     when empty-handed, divided by 40.
   - **Why it is safe:** the shaping term is γφ(s′) − φ(s), with φ = 0 at the end of an episode, so it does not
     change which policy is optimal.
   - **Result:** on its own, in the pilot budget, it was still not enough. Validation and test always use the raw
     reward.
3. **Behaviour cloning (BC) warm start**, one DAgger-style round.
   - **Data:** 256 training-map nights. The scripted brain plays with 20% random actions, so the data includes
     off-route states. Every state is labelled with the noise-free scripted action.
   - **Size:** 230,400 samples.
   - **Training:** 8 epochs. The value head is left untouched for PPO.
   - **Held-out action accuracy:** 0.909–0.922 across the 5 seeds.
4. **PPO fine-tuning from the BC weights.** This is the method reported below.

## PPO settings

Settings are in `training/lanternfall/v2/ppo.py` and `training/scripts/run_tallow_week4.py`. They were fixed
before the five runs.

| Setting | Value |
|---|---|
| Budget | 1M environment steps per seed; seeds 1–5 |
| Rollout | 12 environments × 160 steps |
| Updates | 4 epochs × 4 minibatches |
| Learning rate | 1e-4, linear anneal |
| γ / λ | 0.995 / 0.95 |
| Clip | 0.2; value clipping off |
| Entropy coefficient | 0.003 |
| Reward | Shaping 1.0; reward × 0.1 |
| Value warm-up | First 10 updates train only the value head |
| Checkpoint selection | Every 200k steps on 32 validation nights; `best.json` has the best greedy score difference |

**Cost on a laptop CPU (i7-13620H):**

- BC data collection: 128 s.
- BC training: 4–11 min per seed.
- PPO: about 750–780 environment steps/s, so 27–47 min per seed. One run logged 8.5 h, which included time
  with the laptop asleep.

### Validation curves

Greedy Tallow score minus Keeper score on the same 32 validation nights at every check. The selected
checkpoint is in bold.

| Seed | BC start | 200k | 400k | 600k | 800k | 1M |
|---|---|---|---|---|---|---|
| 1 | −5.9 | −7.3 | −5.1 | **+20.8** | +12.7 | +17.6 |
| 2 | −16.4 | −5.6 | +6.4 | +12.6 | +8.5 | **+15.8** |
| 3 | −12.0 | −5.3 | +2.8 | +11.3 | **+12.7** | +4.5 |
| 4 | −14.5 | +5.2 | +10.7 | +13.8 | **+19.5** | +18.8 |
| 5 | −22.8 | −0.3 | +7.8 | +8.8 | +10.5 | **+24.0** |

The selected checkpoints were picked as the maximum over 32 nights, so their validation scores are optimistic.
The test results below fix that.

## Test results (1,000 unseen maps, run once)

The table uses the IQM over nights (rliable's interquartile mean) with a 95% percentile-bootstrap CI.
"Diff" is Tallow's score minus the Keeper's score.

| Policy | Tallow score IQM | Diff IQM | Win rate |
|---|---|---|---|
| Scripted brain (reference) | 64.86 [63.70, 66.05] | 15.09 [13.44, 16.77] | 0.729 |
| Random | 0.00 | −58.78 | 0.000 |
| BC only, 5 seeds | 36.08–40.21 | −14.75 to −10.11 | 0.291–0.361 |
| **BC + PPO, 5 seeds (stratified aggregate)** | **62.87 [62.08, 63.64]** | **14.96 [13.97, 15.91]** | **0.668** |
| BC + PPO, best seed (5) | 66.62 [64.67, 68.53] | 18.27 [15.89, 20.64] | 0.688 |

**Paired comparisons** use the same map seeds and Keeper ε (95% CI):

- **PPO vs its own BC start:** the score difference improves by **+27.66** [+26.89, +28.49], and Tallow's own
  score by +23.51 [+22.87, +24.13].
- **PPO vs the scripted brain:** diff **−2.21** [−3.10, −1.37] and win rate −0.061 [−0.077, −0.045] over all runs.
  - Per seed, diff ranges from −3.73 to +0.18.
  - Only seed 5's interval includes 0: +0.18 [−1.93, +2.27].
- **Behaviour against Shades** (mean per night):
  - Embers lost to Shades: 0.53–1.22 for PPO, against 1.23 for scripted.
  - "Safe in light" scenario: 0.64–0.90 for PPO, against 0.58 for scripted.
- **Douses:** about 8.5–9.0 per night for PPO, against 12.3 for scripted. So the learned policy douses the
  Keeper's lanterns less and wins mostly by feeding more of its own.

### Scenario suite

There are 11 hand-made cases with 50 seeds each. A case passes if the policy's success rate is at least the
scripted rate − 0.05, or reaches the case's absolute threshold.

| | Passed |
|---|---|
| Scripted | 11/11 |
| BC + PPO | 5/11 (seeds 1–4), 6/11 (seed 5) |
| BC only | 4–5/11 |
| Random | 0/11 |

The PPO runs fail every tool case and the roof case:

| Case | Scripted | BC + PPO, 5 seeds |
|---|---|---|
| `buy_tool` | 1.00 | 0.02–0.04 |
| `bell_shades_closing` | 1.00 | 0.00–0.34 |
| `hook_from_range` | 1.00 | 0.20–0.84 (seed 5 passes) |
| `roof_ladder_to_cart` | 1.00 | 0.14–0.28 |

They also fail `douse_dim_rival` and `scare_thief`.

## What this means

- **PPO did real work.** On its own, BC copies 91% of the scripted brain's actions and still loses to the Keeper.
  Small mistakes compound over a 900-tick night: the classic covariate-shift problem of imitation learning.
  PPO turned that into a policy that beats the Keeper in 67% of test nights.
- **It does not yet match the hand-written brain.** Overall it is about 2 points of score difference behind the
  scripted brain, with tight confidence intervals, and it ignores the tools. Fixing this, rather than claiming a
  win, is part of Week 5 onward.
- **The likely cause is in the data.** In ordinary nights, tool, bell and ladder situations are rare, so neither
  the BC data nor 1M PPO steps contain many of them.
- **Planned remedies,** none run yet: oversample those situations in BC, train with scenario-start curricula,
  and use a longer PPO budget.

## Limitations

- **Small world:** training and test use 1 district (24×24), not the full 72×72 world.
- **One opponent type:** the Keeper is a scripted stand-in with random noise, not a human. Human evaluation is
  Week 13.
- **No independent check:** hyper-parameters come from a handful of pilots, there was no separate sweep, and five
  seeds is a small sample.
- **Weights not committed:** they stay in the git-ignored `training/runs/`. No trained Tallow ships in `/play` yet.
- **Commit hash:** `results.json` records `git_commit` 727d6c2. The evaluation ran on the uncommitted Week 4
  working tree on top of that commit, and that code is what the Week 4 commit adds.

## Reproduce

```bash
cd training
pip install -r requirements-train.txt --index-url https://download.pytorch.org/whl/cpu
python scripts/run_tallow_week4.py            # BC + PPO, seeds 1-5 (several hours on a laptop CPU)
python scripts/eval_tallow.py --runs "runs/tallow/ppo_seed*/best.json" \
    --init-runs "runs/tallow/bc_seed*/bc.json" --split test --workers 8
```

PPO runs are seeded but have not been checked for bit-for-bit reproducibility across machines or thread
counts. The evaluation is seeded throughout: the map seeds, the Keeper ε cycle and the bootstrap.
