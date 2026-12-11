# lanternfall: Night Market

**Light the night market before the dark drinks it, with and against AI that learns from players.**

> 🚧 **In development: Week 2 of 8 done.** A grey-box night is playable at `/play`. The AI in it is a hand-written scripted baseline; no trained model has shipped yet.

Lanternfall is a browser game and, underneath, an end-to-end machine-learning project. You are a Keeper carrying embers to light a floating night market before full dark, while Shades drink the light. Three AI characters share the market:

| Character | Role | How its brain is made |
|---|---|---|
| **Tallow** | Rival moth | PPO, then a self-play league ranked on an Elo ladder of its own checkpoints, then a GRU policy that adapts to your style mid-game |
| **Wick** | Lamplighter partner | PPO trained *with a behaviour-cloned model of real players*, compared blind against a self-play-trained version |
| **The Warden** | Director | Matches you to a real, versioned checkpoint near your skill level |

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
| 3 | Tallow learns (PPO) and the checkpoint ladder |
| 4 | Self-play league, Elo, the /lab page and model cards |
| 5 | Blender art and the vibe pass, Daily Market ghosts |
| 6 | Learning from humans (BC), Wick v2, GRU adaptation |
| 7 | Blind human evaluation, Train Your Moth |
| 8 | Accessibility, performance, launch |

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
apps/web/        Next.js static site: landing, /play, and the TypeScript sim twin (lib/sim)
training/        Python reference sim, Gymnasium env, golden-file generator, tests
shared/golden/   Golden maps and rollouts both sims must reproduce
worker/          Cloudflare Worker + D1 schema for opt-in run logging
docs/            SIM_SPEC (rules), DATA (privacy), PLAYTEST, AUDIT (what was wrong with v0)
scripts/         CI guards (IP + honesty)
GAME_PLAN.md     Full game + ML design
```

## License

Code: [MIT](LICENSE). Third-party assets and fonts: see [CREDITS.md](CREDITS.md).
