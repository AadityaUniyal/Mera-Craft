# Training the AI characters

How each trained brain was made, what worked, what did not, and how it scores. Test numbers are copied
from evaluation files that only the evaluation scripts write; validation and pilot numbers are marked as such.

- [Week 4: Tallow, the rival moth](#week-4-tallow-the-rival-moth)
- [Week 5: the Shades, a hunting team](#week-5-the-shades-a-hunting-team)

## Week 4: Tallow, the rival moth

Every test number in this part is copied from [`eval/results.json`](../eval/results.json), which only
`training/scripts/eval_tallow.py` writes. Validation and pilot numbers are marked as such.

### The task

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

### Network

`training/lanternfall/v2/model.py`, architecture id `conv2-fc1-v1`:

- **Convolutions:** conv 3×3 (18→16), then conv 3×3 stride 2 (16→32), giving 6×6×32.
- **Head:** the convolution output is flattened and joined with the 29 scalars, then fc 256, ReLU.
- **Outputs:** a policy head (8 actions) and a value head.
- **Size:** 312,153 parameters, about 0.8M multiply-adds per step.

The weights export to JSON (float32, base64). `apps/web/lib/policy/net.ts` runs the same forward pass in the
browser. CI checks it against PyTorch on 16 golden cases (`shared/golden/policy`; maximum error 0 in float32).

### What was tried, in order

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

### PPO settings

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

#### Validation curves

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

### Test results (1,000 unseen maps, run once)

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

#### Scenario suite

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

### What this means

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

### Limitations

- **Small world:** training and test use 1 district (24×24), not the full 72×72 world.
- **One opponent type:** the Keeper is a scripted stand-in with random noise, not a human. Human evaluation is
  Week 13.
- **No independent check:** hyper-parameters come from a handful of pilots, there was no separate sweep, and five
  seeds is a small sample.
- **Weights:** training runs stay in the git-ignored `training/runs/`. Since Phase 6.2, the median PPO run is
  exported to `apps/web/public/models/` and plays in `/play` (race mode).
- **Commit hash:** `results.json` records `git_commit` 727d6c2. The evaluation ran on the uncommitted Week 4
  working tree on top of that commit, and that code is what the Week 4 commit adds.

### Reproduce

```bash
cd training
pip install -r requirements-train.txt --index-url https://download.pytorch.org/whl/cpu
python scripts/run_tallow_week4.py            # BC + PPO, seeds 1-5 (several hours on a laptop CPU)
python scripts/eval_tallow.py --runs "runs/tallow/ppo_seed*/best.json" \
    --init-runs "runs/tallow/bc_seed*/bc.json" --split test --workers 8
```

PPO runs are seeded but have not been checked for bit-for-bit reproducibility across machines or thread
counts. The evaluation is seeded throughout: the map seeds, the Keeper ε cycle and the bootstrap.

## Week 5: the Shades, a hunting team

Every test number in this part is copied from [`eval/shades_results.json`](../eval/shades_results.json), which
only `training/scripts/eval_shades.py` writes. Validation and pilot numbers are marked as such.

### The task

- **World:** sim v2, one 24×24 district, one 900-tick night per episode. Shades appear at ticks 60, 300 and 600
  (up to 3), move every second tick, and after a catch or a drain skip 10 ticks (sated).
- **The learner is the team.** One shared network moves every Shade, each from its own 2,207-value observation,
  with 5 actions (stay, N, S, E, W). The same weights run once per Shade, so the brain can run in the browser
  without any shared state between Shades (centralised training, decentralised execution).
- **Reward:** the sim's Shade reward, shared by the team: +1 per ember taken from a caught Keeper, +0.5 per drain
  of a dim lantern. No shaping.
- **Opponents:** lighter 0 is the scripted Keeper with a random-action rate ε drawn from 0–40% per night.
  Lighter 1 comes from a **Keeper population** fixed before training (`shade_env.py`):

  | Population | Members | Used in |
  |---|---|---|
  | train | scripted ε 0, 20, 40%; Tallow PPO and BC nets of Week 4 seeds 1–3 | training, validation, test |
  | held-out | scripted ε 10, 30%; Tallow PPO and BC nets of Week 4 seeds 4–5 | test only |

  The held-out group asks whether the Shades learned to hunt Keepers in general or only the ones they trained on.
- **Splits:** the same map seeds as Week 4. Validation (27 nights, train population) only picks checkpoints. The test
  split was run once, after all training ended.

### Observation amendment (Phase 5.1)

A Shade used to see Keepers only inside its 11×11 patch, while the scripted Shade team senses them up to 16 cells
away. A MAPPO pilot on that observation (pilot 1 below) learned to drain lanterns but almost never caught anyone.
The amendment ([SIM_SPEC_V2](SIM_SPEC_V2.md), 2026-12-14) points a Shade's first two far vectors at the nearest
carrying, unstunned Keeper within 16 cells and the nearest drainable lantern. Other roles are unchanged; the
Python and TypeScript observations and the golden files were regenerated together.

### What was tried, in order (pilots, validation numbers)

Mean Shade reward per night on the 27 validation nights.

| Pilot | Start | Settings | Budget | Best validation | Catches per night |
|---|---|---|---|---|---|
| 1 | random weights, old observation | lr 3e-4, entropy 0.01 | 101k decisions | 2.02 | 1.6 |
| 2 | random weights, amended observation | lr 3e-4, entropy 0.01 | 300k | 2.96 | 6.4 |
| 3 | behaviour cloning, amended observation | lr 1e-4, entropy 0.003 | 300k | 8.41 | 26.7 |

- **Pilot 1** gained reward almost only from drains (2.33 per night) with 1.6 catches: it could not find Keepers
  it could not see. This is what triggered the amendment.
- **Pilot 2** started catching but stayed far from the BC start of pilot 3 (6.63 before any PPO).
- **Pilot 3** became the method: behaviour cloning, then MAPPO with a small learning rate and entropy bonus, as
  for Tallow in Week 4.

### Method (fixed before the runs)

`training/scripts/run_shades_week5.py`:

1. **Behaviour cloning** of the scripted Shade team: 256 train-map nights, the scripted team plays with its own
   20% random moves, each state labelled with its noise-free chase move (181,607 samples, 8 epochs). Held-out
   action accuracy 0.889–0.893 over seeds 1–3.
2. **MAPPO** (Yu et al., 2022) from each BC start, 600k decisions, seeds 1–3: the critic reads the whole map
   (global state), seen only in training.
3. **Ablation, same everything except the critic:** the "local" critic is the actor's own value head averaged over
   the active Shades' local observations (an IPPO-style decentralised critic with the shared team reward).

| Setting | Value |
|---|---|
| Rollout | 12 environments × 128 decisions |
| Updates | 4 epochs × 4 minibatches, clip 0.2 |
| Learning rate | 1e-4, linear anneal |
| γ / λ | 0.99 / 0.95 |
| Entropy coefficient | 0.003 |
| Value warm-up | first 10 updates train only the critic |
| Actions | sampled, also at validation and test (a deterministic swarm moves identical Shades identically); the generator is seeded from the map seed, so every number is reproducible |
| Checkpoint selection | every 200k decisions on 27 validation nights; `best.json` has the best mean Shade reward |

**Cost on the laptop CPU (from the pipeline log):** MAPPO took 1,091–2,259 s per run with the central critic and
708–924 s with the local one. The central critic is a second network over the whole map. Wall-clock times were
not controlled for other load on the machine.

#### Validation curves

Mean Shade reward on the same 27 validation nights; the selected checkpoint is in bold.

| Run | BC start | 200k | 400k | 600k |
|---|---|---|---|---|
| central 1 | 6.63 | 8.19 | **9.69** | 9.02 |
| central 2 | 7.74 | **8.69** | 7.63 | 7.09 |
| central 3 | 8.13 | 8.54 | 8.24 | **10.24** |
| local 1 | 6.63 | 8.06 | **9.98** | 9.37 |
| local 2 | 7.74 | 9.37 | **10.43** | 9.17 |
| local 3 | 8.13 | **8.91** | 8.20 | 8.28 |

Validation picks the maximum of 4 noisy checks on 27 nights, so these numbers are optimistic; the test below
fixes that.

#### What went wrong during training

- **Two power-offs.** The laptop was shut down from the Start menu twice while the pipeline ran (Windows event
  1074, Dec 25 and Dec 26). The pipeline skips runs that have a `done.json` but cannot resume a run midway.
- **One run was restarted from scratch.** central seed 2 was stopped at 542k of 600k decisions. Its folder was
  kept aside (`training/runs/shades_aborted/`, never evaluated) and the run was trained again from the same BC
  start and seed.
- **Training is not bit-reproducible.** The stopped and the restarted central seed 2 share seed, data and code but
  differ at the 200k check (8.28 against 8.69). Async environment workers and thread scheduling change the order
  of floating-point work. Evaluation does not have this problem: it is seeded throughout.

### Test results (300 unseen maps per Keeper group, run once)

Map seeds 100,000–100,299. Night j pairs population member j mod n with Keeper ε (0, 20, 40)% so every member
meets every ε. Means per night with 95% percentile-bootstrap CIs (2,000 resamples). A method's row is the
per-night mean over its 3 runs.

**Train Keepers** (the Keepers the Shades trained against, on new maps):

| Shade brain | Shade reward | Embers taken | Catches | Drains | Keepers' score |
|---|---|---|---|---|---|
| Hand-written Shades (reference) | 7.52 [6.98, 8.05] | 5.45 [4.89, 5.96] | 26.46 | 4.15 | 101.05 [97.23, 104.78] |
| Random moves | 1.14 [0.97, 1.32] | 0.51 [0.38, 0.65] | 1.56 | 1.25 | 126.74 [122.63, 130.72] |
| Behaviour cloning only | 7.51 [6.99, 8.05] | 5.80 [5.28, 6.30] | 23.72 | 3.43 | 91.23 [87.92, 94.42] |
| MAPPO, central critic | 8.66 [8.09, 9.25] | 6.50 [5.95, 7.05] | 25.87 | 4.33 | 86.97 [83.82, 90.14] |
| **Ablation, local critic** | **9.75 [9.19, 10.30]** | **7.31 [6.75, 7.87]** | 28.37 | 4.88 | 88.94 [85.62, 92.29] |

**Held-out Keepers** (never seen in training):

| Shade brain | Shade reward | Embers taken | Catches | Drains | Keepers' score |
|---|---|---|---|---|---|
| Hand-written Shades (reference) | 7.85 [7.34, 8.42] | 5.75 [5.24, 6.32] | 24.71 | 4.21 | 101.67 [97.90, 105.37] |
| Random moves | 1.13 [0.94, 1.32] | 0.53 [0.40, 0.69] | 1.61 | 1.20 | 127.61 [123.54, 131.61] |
| Behaviour cloning only | 7.22 [6.74, 7.70] | 5.52 [5.06, 5.98] | 23.57 | 3.39 | 92.15 [88.84, 95.51] |
| MAPPO, central critic | 8.54 [8.00, 9.05] | 6.29 [5.76, 6.79] | 24.90 | 4.49 | 90.49 [87.30, 93.92] |
| **Ablation, local critic** | **9.72 [9.15, 10.26]** | **7.16 [6.59, 7.69]** | 27.10 | 5.12 | 89.86 [86.67, 93.15] |

Per run, Shade reward (train / held-out): central 8.98 / 8.46, 8.11 / 7.90, 8.90 / 9.26; local 9.74 / 9.88,
10.52 / 10.70, 8.99 / 8.57; BC 7.34 / 7.23, 7.68 / 7.53, 7.50 / 6.90.

**Paired comparisons** on identical nights, difference in Shade reward per night (95% CI):

| Comparison | Train Keepers | Held-out Keepers |
|---|---|---|
| MAPPO − hand-written | +1.14 [+0.58, +1.72] | +0.69 [+0.12, +1.24] |
| Ablation − hand-written | +2.23 [+1.62, +2.80] | +1.87 [+1.27, +2.42] |
| BC only − hand-written | −0.01 [−0.55, +0.55] | −0.63 [−1.13, −0.13] |
| MAPPO − its BC start | +1.15 [+0.74, +1.56] | +1.32 [+0.97, +1.69] |
| Ablation − its BC start | +2.24 [+1.80, +2.67] | +2.50 [+2.08, +2.91] |
| **MAPPO − ablation** | **−1.09 [−1.47, −0.68]** | **−1.18 [−1.56, −0.79]** |

### What this means

- **The trained Shades beat the hand-written ones, against Keepers they never met too.** Both methods out-score
  the scripted team on both Keeper groups with intervals that exclude zero, and each gains over its own BC start.
  The gap shrinks on held-out Keepers for MAPPO (+1.14 to +0.69) and less for the ablation (+2.23 to +1.87).
- **The centralised critic did not help; it hurt.** This is the opposite of the hypothesis the ablation was built
  to test. With 3 seeds per method the per-run ranges barely overlap (central 7.90–9.26, local 8.57–10.70), and the
  paired difference is about −1.1 on both groups. What we can say: *in this setup* (one district, 600k decisions,
  BC warm start, this critic network), the decentralised critic trained better Shades. We have not tested why.
  Two candidate explanations, neither checked:
  1. the local critic shares the actor's BC-trained convolution layers, while the central critic is a fresh network
     over the whole map that gets only 10 warm-up updates, so its value estimates may be poorer for longer;
  2. with at most 3 Shades in one 24×24 district, each Shade's 11×11 patch plus the far vectors may already carry
     most of what a team value needs, so the global view adds input without adding much information.
  A longer critic warm-up and a 4- or 9-district map would tell these apart.
- **Learned Shades hurt the Keepers more than their reward shows.** Every learned brain, even BC with the same
  Shade reward as the scripted team, cuts the Keepers' score by 9.5–14.1 points per night against the scripted
  team (paired, every interval below zero; MAPPO −14.07 [−16.61, −11.58] on train Keepers). The cause is not
  measured. A likely one is that the scripted team moves at random 20% of the time while the trained policies rarely do, so they keep pressure on Keepers'
  routes without converting it into catches.
- **What ships.** Phase 6.2b ships the ablation's median test run, local seed 1 (`runs/shades/local_seed1/best.json`,
  9.74 / 9.88). Choosing among runs on test numbers uses the test split once more; it picks the median, not the
  best, to keep that bias small, the same median rule as Tallow.

### In the browser (Phase 6.2b)

The shipped Shades (`apps/web/public/models/shades-ppo.json`, local_seed1) sample their moves, as in the
evaluation, but the browser cannot reproduce torch's random stream. They use a portable one instead: the
project's Park–Miller `Rng` seeded from the map seed, and the same inverse-CDF sampler in Python
(`lanternfall/v2/portable.py`) and TypeScript (`sampleAction`). That is the same distribution with a
different random stream, so the test numbers above describe it only if the two samplers really play alike.

- **Parity:** four golden nights (`shared/golden/v2/play_shades.json`; two race nights with the trained Tallow,
  two co-op nights with Wick) match Python on every tick's state hash in Vitest, and race seed 21 also does
  in Chrome. The smallest distance between a draw and a CDF boundary in those nights is 9.8e-5, about 100
  times the forward pass's float error.
- **Sampler check** (`training/scripts/check_shade_sampler.py` → `eval/shade_sampler_check.json`): the shipped
  weights with each sampler on the same 1,000 *validation* nights (train Keepers). Shade reward 9.50
  [9.11, 9.87] with torch's sampler and 9.88 [9.50, 10.27] with the portable one; paired difference
  +0.38 [−0.003, +0.76]. The other four metrics' difference intervals all include zero. So
  there is no evidence the browser Shades are weaker, but the check is not tight: the shade-reward interval
  only just includes zero. Separately, 200,000 portable draws reproduce softmax frequencies within
  4 standard deviations (`test_portable_sampler_frequencies_match_softmax`).
- **Co-op mode is untested by the evaluation.** The Shades were trained and evaluated against two rival
  Keepers; in co-op both Keepers are on one team (the human and scripted Wick).

### Limitations

- **3 seeds per method** and one district. The method comparison is clear on these runs, not a general result
  about centralised critics.
- **Scripted Keepers and Week 4 Tallow nets only.** No human has played against these Shades yet (Week 13).
- **Training is not bit-reproducible** (above); the evaluation is.
- **Commit hash:** `shades_results.json` records `git_commit` 1ccb466 (Phase 6.5). The Shade code it ran is
  unchanged since Phase 5.2 (c4142c2).

### Reproduce

```bash
cd training
python scripts/run_shades_week5.py            # BC, then central and local critics, seeds 1-3
python scripts/eval_shades.py --central "runs/shades/central_seed*/best.json" \
    --local "runs/shades/local_seed*/best.json" --bc "runs/shades/bc_seed*/bc.json" \
    --split test --nights 300 --workers 8
```

On the laptop the evaluation took 1,080 s with 8 workers.
