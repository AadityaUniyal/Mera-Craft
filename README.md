# lanternfall: The Drowned Market

**A 1–4 player browser game where every AI character, from villains to your partner, is trained, not scripted.**

> 🚧 **In development: Week 6 of 14 done; Week 7 (rooms for 2–4 players) under way.** Two players can now share a night from two browsers at `/room/` (WebRTC, lockstep; tested in two tabs on one machine, see [`docs/NETCODE.md`](docs/NETCODE.md)). Your own Keeper is drawn ahead of the network, so it answers a key press on the next frame instead of after about half a second. If your friend leaves, Tallow plays their Keeper until they rejoin with the code. One Canal Walk district is playable at `/play`, with Blender-built streets and characters. The home page hero is a real night played live in your browser by the same trained brains. In *Race the Moth* you play against Tallow's trained brain (behaviour cloning, then PPO; the median of 5 runs), which beats a scripted Keeper on 67% of 1,000 unseen test maps but is still slightly behind the hand-written brain and ignores tools. The Shades now hunt with a trained team brain (both modes) that out-hunts the hand-written Shades on unseen maps and unseen Keepers. See [`docs/TRAINING.md`](docs/TRAINING.md) and `/lab`. Wick, Snuff and the Fence are still the hand-written scripted baseline.

Lanternfall is a browser game and, underneath, an end-to-end machine-learning project. Each dusk a drowned market rises from the flooded city of Vell, held up by its lanterns. You and up to three friends are Keepers who carry embers through canals, rooftops and alleys to keep it lit until dawn. Every other character is an AI with its own role and its own way of being trained:

| Character | Role | How its brain is made (planned) |
|---|---|---|
| **Wick** | Your apprentice partner | PPO trained *with a behaviour-cloned model of real players*; follows typed commands through a small intent model we train |
| **Tallow** | Rival moth | PPO, then a self-play league on an Elo ladder, then a GRU that adapts to your style |
| **Shades** | Villain swarm | Multi-agent PPO with shared weights |
| **The Ink Matron** | Villain boss | Hierarchical policy with attention that commands the Shades |
| **Snuff** | Thief | Trait-conditioned PPO (sneaky, cowardly), checked by behavioural tests |
| **The Fence** | Merchant | Trait-conditioned PPO (greedy) plus a price bandit that resets every night |
| **The Warden** | Director | Matches each room to real, versioned checkpoints near its skill |

All brains are trained offline in PyTorch on a laptop CPU and run in your browser through a TypeScript forward pass. Python and the browser are checked against each other in CI. Every brain is evaluated on maps and players it has never seen, and retrained from opt-in, anonymous player runs only when it passes a regression gate.

## The honesty rule

Every AI number shown in the game will come from a live forward pass or from a published, re-runnable evaluation file. CI enforces this. An earlier version of this repo did not meet that bar. [`docs/AUDIT.md`](docs/AUDIT.md) explains what was wrong. The old code is preserved at the git tag `legacy/mindcraft-v0`.

## Plan

The full design (world, modes, training categories, evaluation protocol, ₹0 stack, milestones) is in [`GAME_PLAN.md`](GAME_PLAN.md).
Each week is broken into small, separately committed phases in [`docs/ROADMAP.md`](docs/ROADMAP.md).

| Week | Milestone |
|---|---|
| 0 | Clean slate, static site, CI guards ✅ |
| 1 | Python ↔ TypeScript simulation twins and parity tests ✅ |
| 2 | Playable grey-box and opt-in data logging ✅ |
| 3 | Sim v2: 72×72 world of 9 districts, height, tools, roles ✅ |
| 4 | Training harness and Tallow PPO ✅ |
| 5 | Shades trained as a multi-agent team |
| 6 | Vertical slice: one district at final art quality, new home page |
| 7 | Vertical slice: 2–4 player rooms (P2P lockstep) |
| 8 | Snuff and the Fence: trait-conditioned agents, personality tests |
| 9 | Wick understands typed commands (NLP) |
| 10 | Learning from humans: BC model, Wick v2 |
| 11 | The Ink Matron (hierarchical, attention) and Tallow's league |
| 12 | The full world and story nights |
| 13 | Blind human evaluation, model cards |
| 14 | Launch |

## Simulation speed (sim v2)

Measured with `python training/scripts/bench_env_v2.py` on one laptop (i7-13620H), **on battery**, so plugged-in
numbers will be higher. Median environment steps per second; raw numbers in [`eval/bench_env_v2.json`](eval/bench_env_v2.json).

| World | Sim only | Sim + observation | Full env (one process) | Full env (8 processes) |
|---|---|---|---|---|
| 1 district (24×24) | 51,289 | 5,360 | 2,376 | 11,770 |
| 4 districts (48×48) | 21,884 | 2,995 | 1,445 | 7,926 |
| 9 districts (72×72) | 10,225 | 1,532 | 450 | 2,577 |

Building the 2,207-value observation is the main cost. "8 processes" means separate worker processes,
not a batched NumPy environment. Week 4 rewrote observation building to keep map-wide planes and
update only what changed each tick. The output is bit-identical to the original, which
`training/tests/test_obs_fast_v2.py` checks. PPO training on 1 district ran at about 750–780 steps/s
including learning ([`docs/TRAINING.md`](docs/TRAINING.md)).

## Tallow, Week 4 results (test split, 1,000 unseen maps)

From [`eval/results.json`](eval/results.json), written only by `training/scripts/eval_tallow.py`. IQM with 95% bootstrap CI.

| Policy | Tallow score | Score minus Keeper's | Win rate | Scenarios passed |
|---|---|---|---|---|
| Hand-written scripted brain | 64.86 [63.70, 66.05] | 15.09 [13.44, 16.77] | 0.729 | 11/11 |
| Behaviour cloning only (5 seeds) | 36.08–40.21 | −14.75 to −10.11 | 0.29–0.36 | 4–5/11 |
| **BC + PPO (5 seeds, aggregate)** | **62.87 [62.08, 63.64]** | **14.96 [13.97, 15.91]** | **0.668** | 5–6/11 |

- **Gain from PPO:** the score difference goes up by +27.7 [+26.9, +28.5] over each run's own BC start.
- **Still behind the hand-written brain:** −2.2 [−3.1, −1.4] in paired score difference.
- **What it doesn't do yet:** buy or use tools, or climb ladders.

[`docs/TRAINING.md`](docs/TRAINING.md) covers the protocol, the failed pure-PPO pilot and what comes next.

## Shades, Week 5 results (test split, 300 unseen maps per Keeper group)

From [`eval/shades_results.json`](eval/shades_results.json), written only by `training/scripts/eval_shades.py`.
Mean Shade reward per night (embers taken + 0.5 per drain) with 95% bootstrap CI; 3 runs per method.

| Shade brain | Train Keepers | Held-out Keepers |
|---|---|---|
| Hand-written Shades | 7.52 [6.98, 8.05] | 7.85 [7.34, 8.42] |
| Behaviour cloning only | 7.51 [6.99, 8.05] | 7.22 [6.74, 7.70] |
| MAPPO (centralised critic) | 8.66 [8.09, 9.25] | 8.54 [8.00, 9.05] |
| **Decentralised critic (ablation)** | **9.75 [9.19, 10.30]** | **9.72 [9.15, 10.26]** |

- **Both trained methods beat the hand-written Shades**, also against Keepers they never trained with.
- **The centralised critic did not help:** MAPPO minus the ablation is −1.09 [−1.47, −0.68] and
  −1.18 [−1.56, −0.79] on identical nights. In this small setup (one district, 3 seeds) the simpler critic won;
  the reasons are untested ([`docs/TRAINING.md`](docs/TRAINING.md#week-5-the-shades-a-hunting-team)).

## Run locally

```bash
cd apps/web
npm install
npm run dev        # http://localhost:3000
npm run build      # static site in apps/web/out
```

## Deploy (free)

The site is a static export. On **Cloudflare Pages**, connect this repository and set:
- **Root directory:** `apps/web`
- **Build command:** `npm run build`
- **Output directory:** `out`

No environment variables are needed for the site. To collect opt-in runs, deploy the Worker in
[`worker/`](worker/README.md) and set `NEXT_PUBLIC_RUNS_ENDPOINT` to its URL. Without it, the game never sends anything.
What is collected and why: [`docs/DATA.md`](docs/DATA.md). Running a playtest: [`docs/PLAYTEST.md`](docs/PLAYTEST.md).

## Repository layout

```
apps/web/        Next.js static site: landing, /play, TypeScript sim twins (lib/sim, lib/sim2), policy net (lib/policy)
training/        Python reference sim, Gymnasium env, PPO/BC training, evaluation, golden files, tests
shared/golden/   Golden maps and rollouts both sims must reproduce
worker/          Cloudflare Worker + D1 schema for opt-in run logging
docs/            SIM_SPEC and SIM_SPEC_V2 (rules), TRAINING (Tallow, Shades), DATA (privacy), PLAYTEST, AUDIT (v0)
scripts/         CI guards (IP + honesty)
GAME_PLAN.md     Full game + ML design
```

## License

Code: [MIT](LICENSE). Third-party assets and fonts: see [CREDITS.md](CREDITS.md).
