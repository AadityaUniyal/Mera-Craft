# Lanternfall: Night Market. Full game and ML design

> Status: design v2 (2026-12-11). This replaces the earlier single-rival plan.
> Evidence base: `../reports/RL browser game design research.md`. Its notes are in `../research_notes/RL browser game design research/`.
> Rule for this document: anything not measured yet is a **target** or an **estimate**, never a result.

---

## 1. What we are building, in one paragraph

**Lanternfall: Night Market** is a browser game set in a floating night-market district. Dusk is falling and the lanterns are going out. You play a **Keeper** who carries embers from glow-carts to light the market's lanterns before full dark, while **Shades** drift through the lanes and drink the light. Three kinds of AI share the market with you:

- **Tallow**, a rival moth, trained by self-play.
- **Wick**, a lamplighter companion, trained to work with *real humans*.
- **The Warden**, a director that picks which trained brain you face.

Every brain is trained offline in PyTorch on a laptop. It runs live in your browser and is versioned like a production model. Each one is evaluated on maps and players it has never seen, and **improved from real players' games through an opt-in data loop**. The game is the stage. The product is a complete, honest ML lifecycle you can play.

**Why this is different.** The research found almost no publicly playable browser game where a developer-trained agent:

1. is the core opponent or partner,
2. visibly improves from real players' games, and
3. publishes honest evaluation inside the game.

That gap still has to be checked against itch.io and the Overcooked-AI demo, so we claim a *measured* result, not "first ever".

---

## 2. Players and modes

| Mode | Players | AI involved | Why it exists |
|---|---|---|---|
| **Race the Moth** (solo) | 1 human | Tallow (rival), Shades | Fun "can you beat it?" hook. Pick any rung of Tallow's checkpoint ladder (Gen 0 → final). |
| **Lamplighters** (co-op) | 1 human + Wick | Wick (partner), Shades | **The main ML experiment.** Does a partner trained with a model of humans coordinate better with real people? |
| **Daily Market** (async multiplayer) | Everyone, same seed per day | Ghost replays of other players and of Tallow | Multiplayer feel at ₹0. It also produces consented human data for training. |
| **Train Your Moth** | 1 human | Your personal moth | A copy of Tallow fine-tuned in your browser on *your* runs by behaviour cloning. It stays on your machine and never touches the official model. |
| *Stretch:* **Night Rooms** (live) | 2–4 humans, peer-to-peer | Bots fill empty slots | Live multiplayer through Trystero WebRTC. The host runs the simulation and the bots. |

There is no signup and no paywall. A first-time visitor is playing within 15 seconds.

---

## 3. Theme, world and layout

### 3.1 The world
The Lanternfall Bazaar is a market district on a slab of rock floating above an indigo cloud sea. It opens only at dusk. Light is the currency: lit lanterns keep the market alive and keep Shades away. Each night is **3 minutes**, running from amber dusk to ink-black dark. The light radius shrinks as the night deepens, so the music and the sky act as the clock.

### 3.2 District layout (seeded, so every night is a new map)
```
                 [ Moon Gate ]  (spawn: Shades drift in from the cloud edge)
        ┌───────────────────────────────────────────┐
        │  LANTERN ROW      ▲ ramp     SPICE ALLEY   │
        │  stalls ■ ■ ■ ■           ■ ■ ■ ■ stalls   │
        │        glow-cart ◆      ◆ glow-cart        │
        │              ╔═════════════╗               │
        │   bridge ═══ ║ LAMP TOWER  ║ ═══ bridge    │   ← central hub: Kilns / home bases
        │              ╚═════════════╝               │
        │  CANAL WALK ~~~~~~~~~~~~~~~~~~~~ canal     │   ← bridges are choke points
        │  stalls ■ ■ ■     ◆ glow-cart    ■ ■ ■     │
        └───────────────────────────────────────────┘
                 [ Cloud Edge ]  (impassable)
```
- **Simulation grid:** 24×24 cells with 3 height levels (ground, ramps, stall platforms). Python and TypeScript run identical rules.
- **Districts:** Lantern Row (open and fast), Spice Alley (narrow, crowded with stalls), Canal Walk (water splits it and bridges are chokepoints).
- **Seeded generator:** each seed varies stall placement, glow-cart positions, bridge count (1–3) and Shade entry points. Training, validation and test seed ranges never overlap.

### 3.3 Cast (original IP, nothing from Minecraft)
| Character | Who | Look (Blender) | Brain |
|---|---|---|---|
| **The Keeper** | You | A short figure in an ochre hooded cloak with a lantern on a pole and no visible face. Rounded shapes. | Human |
| **Tallow** | Rival moth | A plump amber moth with soft wing panes and a dust trail. Its glow lights the ground. | PPO + self-play league |
| **Wick** | Companion | A small paper-lantern sprite on stilt legs that hops. Its flame colour shows its brain version. | PPO trained with a human model (BC) |
| **Shades** | Antagonists | Ink puddles with two pale eyes. They stretch toward light thieves and flatten in bright light. | Scripted v1 (labelled). Stretch: trained. |
| **The Warden** | Director | An unseen owl silhouette on the Lamp Tower. | Adaptive matchmaking (see §5.5) |

### 3.4 Core loop (minute to minute)
1. **Gather.** Walk over a glow-cart to take an ember. You can carry up to 3.
2. **Light.** Bank embers into a stall lantern. A lit lantern scores, creates a safe zone, and slowly dims over time.
3. **Defend the light.** Shades drink from dim lanterns and steal carried embers on contact. There is no death, just a 0.4 s stun and a lost carry, so a 60-second visitor never hits a fail screen.
4. **Compete or cooperate.**
   - In a Race, lanterns are claimed by colour, and relighting a rival's lantern costs 2 embers.
   - In Lamplighters, you and Wick share one team score.
5. **Dawn card.** Shows the score, Tallow's or Wick's brain version, and the seed, with the options [Rematch], [Swap brain], [See how it was trained → /lab].

### 3.5 Vibe
- **Palette:** night indigo #1B1838, deep teal #1F5C63, moss #5A8F6A, ember amber #FFB347, kiln orange #FF7A3D, ink #0D0B14, pale eye #E8E6FF.
- **Lighting:** one shared palette texture, baked AO, fog matched to the sky colour, and selective bloom on emissive lanterns only. The theme turns a performance constraint into the look.
- **Audio:** procedural WebAudio:
  - a pad drone whose filter closes as the night deepens;
  - pentatonic chimes for lighting, pitching up on combos;
  - stereo-panned Shade sighs;
  - Tallow's wing flutter.
  - It needs no audio files.
- **Game feel:** squash and stretch, hitstop on stuns, lantern ignition particles, and camera ease-in on dawn.

---

## 4. Art pipeline (Blender, ₹0)

| Step | Tool | Rule |
|---|---|---|
| Model | Blender 5.x, pinned to one version for the whole project | Low-poly, modular kit snapped to a 1 m grid |
| Material | One **palette texture** (5–8 colours plus 2 accents) | Principled BSDF only. Bake procedural nodes, because the glTF exporter drops them. |
| Lighting | Bake AO on static kit pieces | No runtime shadow maps. Emissive lanterns carry the scene. |
| Animation | **Procedural in code**: wing sine waves, springs, squash and stretch | Avoids rigging. The Keeper is animated by bob and sway. Shades use shape keys exported as morph targets. |
| Export | glTF 2.0 (.glb) | One NLA action per clip, if any |
| Optimise | `gltf-transform inspect` → `optimize` with meshopt | Check sizes before and after, and record them |
| Props | Kenney (CC0); Quaternius (its own licence: no redistribution, so keep its files out of the public repo or list them in CREDITS) | Every asset logged in `CREDITS.md` |
| **Avoid** | Mixamo (its community FAQ reportedly forbids ML-training use [UNCERTAIN]); AI-generated meshes (unclear licences) | |

**Asset list for v1:**
- ground and edge tiles ×6;
- stalls ×4 variants;
- lantern post;
- glow-cart;
- Lamp Tower;
- bridge;
- canal edge;
- crates and awnings ×5;
- Keeper, Tallow, Wick and Shade.

**Budgets (targets to measure):** ≤100 draw calls (instancing), ≤100k triangles on screen, ≤4 MB of 3D assets after compression.

---

## 5. The ML system: training, learning, adapting

### 5.1 One environment, two languages
- `shared/spec/env_spec.json` defines the grid, tick rate (5 Hz), observation layout and normalisation, actions, rewards and night schedule. **Both languages read it.**
- `training/lanternfall_env/` is a Gymnasium and PettingZoo environment in Python, used for training.
- `apps/web/lib/sim/` is the same rules in TypeScript, used in the game, the /lab page and the evaluation re-run in the browser.
- **Parity tests in CI:**
  - identical maps for 500 seeds;
  - about 1,000 golden observations within 1e-4;
  - torch vs TypeScript action probabilities within tolerance, with ≥99.9% argmax agreement;
  - 200-step GRU rollouts;
  - closed-loop replays that reproduce identical scores.

**Agent interface** (shared by Tallow and Wick):
- **Observation**, about 40 floats:
  - 8 rays × {wall, ember source, lantern state, Shade, other agent};
  - carried embers;
  - home or target direction;
  - night fraction;
  - partner/rival carry;
  - a mode flag.
- **Actions:** Discrete(6): stay, N, S, E, W, interact.

### 5.2 The training categories (stacked, each one visible in the game)

| # | Category | Applied to | Method | Visible in game as |
|---|---|---|---|---|
| 1 | **Baseline** | Tallow and Wick | Scripted greedy rules (Gen 0) | The bottom rung of the ladder and the yardstick for every metric |
| 2 | **Reinforcement learning** | Tallow v1 | PPO (CleanRL-style, CPU) | Time-lapse from random flailing to competent play; checkpoint brains selectable in game |
| 3 | **Self-play league** | Tallow v2 | Self-play against a pool of past checkpoints, opponent sampling by win rate, **Elo ladder** | A ladder of past Tallows plus a cross-play matrix on /lab |
| 4 | **Learning from humans** | Human model | **Behaviour cloning** on consented, filtered human runs | "Human-style" ghost; a data card with the run count |
| 5 | **Human-aware RL** | Wick v2 | PPO trained *with the BC human model as partner* (Carroll et al. 2019, applied to a new game) | Wick v1 (trained with copies of itself) vs v2 (trained with the human model), compared blind |
| 6 | **Adaptation within a game** | Tallow v3 | **GRU recurrent policy** trained against varied opponent styles | Tallow visibly shifts strategy mid-night against careless vs aggressive players |
| 7 | **Continual retraining** | All brains | Weekly loop: logged runs → filter → retrain → **regression gate** → release | A versioned changelog on /lab, e.g. "v3 learned to block the bridge most players use" |
| 8 | **On-device learning** | Your moth | Behaviour cloning in a Web Worker on your own runs | The "Train Your Moth" mode (personal only) |

### 5.3 Compute plan (estimates; benchmark in week 1)
- **Reference point:** a comparable toy environment runs at about 12.5K steps/s on an old laptop CPU, and PPO needed about 1.3–3M steps on it. Lanternfall's speed is **not measured yet**.
- **Week 1 gate:** measure steps/s. If the environment is below about 2K steps/s, shrink the map or vectorise with numpy, or use a free Kaggle or Colab notebook.
- **Targets:** each PPO run ≤3 h on CPU, 5 training seeds per method, and the **median** run shipped.

### 5.4 Evaluation protocol (this is the portfolio signal)
- **Map seeds:**
  - train 0–49,999;
  - validation 50,000–50,999, used to select checkpoints;
  - test 100,000–100,999, touched once per release.
- **Statistics:** IQM with bootstrap 95% CIs via `rliable`. Paired per-seed differences between versions. All training seeds shown, not just the best.
- **Agents:** an Elo ladder across all Tallow checkpoints, computed from round-robin matches on test seeds.
- **Human evaluation, the headline:** blind A/B playtests of Wick v1 vs v2. Players don't know which brain they have, and **none of them contributed training data** (no leakage).
  - **Primary metric (pre-registered):** team lanterns lit per night, v2 minus v1, with a 95% CI.
  - **Secondary:** a 1–5 "felt like a good partner" rating and Tallow's win rate against humans per checkpoint.
- **Adaptation metric:** GRU vs feed-forward Tallow, scored against 3 scripted player styles. The test passes only if the GRU wins against more styles.
- **Model cards:** one per released brain, generated from `eval/results.json` with data, metrics, limitations and the hash.

### 5.5 Adaptive difficulty that stays honest (the Warden)
The Warden keeps a running skill estimate for each player, using an Elo-style update stored only in your browser. It then **chooses which existing checkpoint** of Tallow you race next, aiming for about a 50% win rate. It never edits weights and never fakes numbers. It simply matchmakes you against real, versioned brains, and the badge always shows which one.

### 5.6 The data loop (consent first)
1. **Opt-in toggle** on the title screen, off by default: "Share my anonymous runs to help train Wick."
2. **What is logged:** only (seed, brain version, input sequence, score) under a random ID. No names, emails or IPs are stored.
3. **Storage:** runs go to **Cloudflare D1** through one small Worker.
4. **Nightly GitHub Action:**
   - pulls new runs;
   - **re-simulates** each one and drops runs whose scores don't reproduce;
   - filters out AFK and exploit runs, Drivatar-style;
   - writes a versioned dataset snapshot with a data card.
5. **Retrain → regression gate → release.** A new brain ships only if it beats the old one on test seeds and does not regress on the frozen benchmark suite.
6. **The public model never learns directly from live play,** which blocks data poisoning.

---

## 6. Tech stack and ₹0 hosting

| Layer | Choice | Why |
|---|---|---|
| Web | Next.js with `output: 'export'`, TypeScript strict | Static, free to host |
| 3D | React Three Fiber + drei (or plain Three.js) | `gltfjsx` integration, faster scene work |
| Simulation | Pure TypeScript, fixed 5 Hz tick, renderer interpolates | Deterministic, testable, shared with /lab |
| Inference | **Hand-written TypeScript forward pass** (MLP + GRU) on raw float32 weights plus a JSON manifest (normalisation stats included) | onnxruntime-web adds a ~14 MB wasm; TensorFlow.js looks stalled |
| Training | Python 3.11, PyTorch CPU, Gymnasium/PettingZoo, CleanRL-style PPO, `rliable` | Laptop-feasible |
| Backend | Cloudflare Pages + **one Worker + D1** (runs, ghosts, leaderboards) | Free tier; fails at the cap instead of billing |
| MLOps | GitHub Actions: tests, parity, IP guard, nightly data job, eval, model-card build | Free for public repos |
| Live rooms (stretch) | Trystero P2P, host-authoritative; Open Relay TURN as fallback | ₹0; TURN needs a free signup |
| Avoid | Render free tier (sleeps), Supabase free tier (pauses after a week), Hathora (shut down), Mixamo | Taken from the research |

Free-tier limits change. Re-check D1, Workers and Pages limits on Cloudflare's pages before launch.

---

## 7. What happens to the existing repo
- **Tag first:** `legacy/mindcraft-v0`, plus `docs/AUDIT.md` explaining what was fake and why it was removed. This is the strongest interview story.
- **Keep (port):**
  - the seeded RNG and generator structure (`lib/game/world-generator.ts`);
  - the procedural audio (`lib/audio*`), merged into one engine;
  - CleanRL-style PPO (`training/scripts/train.py`), after fixing the truncation bootstrap;
  - the evaluation-loop pattern;
  - the pytest harness;
  - the `next.config.mjs` security headers.
- **Cut:**
  - every page except landing, /play, /lab and /about;
  - all `app/api/*` routes;
  - Prisma, auth and LLM key-rotation code;
  - all ONNX files and fake metrics;
  - `ml/`;
  - the Minecraft-named environments and models;
  - `unity/`;
  - Docker;
  - the blueprint file.
- **CI guards:** fail the build on Minecraft terms (minecraft, steve, alex, creeper and similar), and on hardcoded AI numbers (`isRealInference`, literal confidence values).

---

## 8. Milestones (8 weeks part-time; estimates)

| Week | Milestone | Ends with |
|---|---|---|
| **0** (3 days) | Clean slate | Legacy tag and AUDIT.md, cuts done, static export deployed to Cloudflare Pages, CI with the IP guard. **A live URL.** |
| 1 | Simulation twins | `env_spec.json`, TypeScript sim + Python env, scripted baselines, parity CI green, **steps/s benchmark recorded** |
| 2 | Playable grey-box + data loop | Race and Lamplighters playable against the scripted brains. Opt-in run logging to D1 live, **so human data collection starts early**. Playtest 1. |
| 3 | Tallow learns (PPO) | 5-seed PPO, eval harness, `results.json`, TypeScript forward pass + golden tests, checkpoint ladder in game |
| 4 | Self-play league + /lab | Elo ladder, cross-play matrix, Brain Inspector (rays, action probabilities, value sparkline), model cards |
| 5 | Blender art + vibe pass | Kit, characters, palette, baked AO, bloom, audio, particles. Daily Market + ghosts + leaderboard. |
| 6 | Learning from humans | Nightly data job; BC human model; Wick v2 trained with the BC partner; GRU Tallow; regression gate |
| 7 | Human evaluation | Blind Wick v1 vs v2 playtests with players who contributed no data, adaptation metric, "Train Your Moth" |
| 8 | Launch | Accessibility (remappable keys, reduced motion, colour-blind-safe badges), performance pass, README + GIF + 90 s video + devlogs, v1.0 tag |

**Cut order if time runs out:** live rooms → Train Your Moth → GRU → Daily ghosts → bloom. **Never cut:** parity tests, evaluation protocol, /lab, honesty guards.

---

## 9. Risks and mitigations

| Risk | Mitigation |
|---|---|
| **Too few human players** for BC | Start logging in week 2. Recruit 20–30 classmates and club members for scheduled playtests. Report the real run count even if it is small. Self-play keeps the game good regardless. |
| Wick v2 doesn't beat v1 | Publish it honestly. The pre-registered metric makes a null result credible. Analyse why with failure replays. |
| Python/TS drift | Shared spec plus 4 parity suites that block merges |
| Data poisoning | Re-simulation, filters, offline-only training, regression gate |
| Privacy | Opt-in, no PII, random IDs, a data deletion note. Follows Graphic Era's data and integrity expectations. |
| Overclaimed novelty | Claim measured deltas only. Survey itch.io and cite Overcooked-AI. |
| Scope creep | Live rooms, trained Shades (MAPPO) and curriculum generation are stretch goals only |
| Looks like Minecraft | Low-poly (not voxel), non-humanoid AI cast, dusk palette, CI IP guard, and asking playtesters "what does this remind you of?" |

---

## 10. Success metrics (targets, not results)
- **ML:**
  - Tallow PPO beats scripted on test seeds (paired CI excludes 0).
  - The Elo ladder is monotonic overall.
  - The Wick v2 vs v1 delta is reported with a CI, whatever its sign.
  - The GRU adaptation test is reported.
  - A clean clone reproduces `results.json` within the CI.
- **Engineering:** all parity suites green, CI green, ₹0 per month, no secrets needed to run.
- **Game:**
  - ≥80% of playtesters finish the tutorial unaided;
  - ≥3 of 5 play a second night;
  - 0 of 5 say "Minecraft" when asked what it reminds them of.
- **Performance:** 60 fps p50 on the author's laptop; ≥30 fps on a mid-range Android phone (Low preset).
- **Recruiter test:** a non-technical person can explain what the AI does after 60 s on the README.

---

## 11. True resume bullet (fill the brackets from `results.json` only)
> Built **Lanternfall**, an original browser game and end-to-end RL system:
> - PPO and self-play agents (Elo ladder of [N] checkpoints), plus a partner agent trained with a behaviour-cloned human model, improving blind human-partner score by [Δ ± CI] over self-play training;
> - GRU opponent adaptation, consented human-data pipeline with re-simulation filtering, and regression-gated retraining;
> - in-browser TypeScript inference with Python↔TS parity tests in CI;
> - ₹0 stack (Cloudflare Pages + D1, GitHub Actions).

---

## 12. Decisions for you (recommended defaults)
1. **Main experiment:** Wick co-op (human-aware RL). *Default: yes.* It is the one with direct literature support and the strongest ML story.
2. **Rendering:** React Three Fiber vs plain Three.js. *Default: R3F* (gltfjsx, faster iteration).
3. **Repo:** rename in place with the legacy tag vs a fresh repo. *Default: rename in place.*
4. **Playtest pool:** who are your 20–30 human players, and when? *Needed by week 2.*
