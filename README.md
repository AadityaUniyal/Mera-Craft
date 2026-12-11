# lanternfall: The Drowned Market

**A 1–4 player browser game where every AI character, from villains to your partner, is trained, not scripted.**

> 🚧 **In development: Week 3 of 14 done.** A grey-box night is playable at `/play`. The AI in it is a hand-written scripted baseline; no trained model has shipped yet. Sim v2 (districts, height, tools, thief, merchant) runs in Python and TypeScript with golden parity tests; it is not wired into `/play` yet.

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

| Week | Milestone |
|---|---|
| 0 | Clean slate, static site, CI guards ✅ |
| 1 | Python ↔ TypeScript simulation twins and parity tests ✅ |
| 2 | Playable grey-box and opt-in data logging ✅ |
| 3 | Sim v2: 72×72 world of 9 districts, height, tools, roles ✅ |
| 4 | Training harness and Tallow PPO |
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
not a batched NumPy environment; batching observations is planned for Week 4. Training budgets will be set from
these measured numbers, re-run on the training machine.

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
apps/web/        Next.js static site: landing, /play, and the TypeScript sim twins (lib/sim, lib/sim2)
training/        Python reference sim, Gymnasium env, golden-file generator, tests
shared/golden/   Golden maps and rollouts both sims must reproduce
worker/          Cloudflare Worker + D1 schema for opt-in run logging
docs/            SIM_SPEC and SIM_SPEC_V2 (rules), DATA (privacy), PLAYTEST, AUDIT (what was wrong with v0)
scripts/         CI guards (IP + honesty)
GAME_PLAN.md     Full game + ML design
```

## License

Code: [MIT](LICENSE). Third-party assets and fonts: see [CREDITS.md](CREDITS.md).
