# Lanternfall: The Drowned Market. Full game and ML design

> Status: design v3 (2026-12-11). It replaces v2, the single-district plan. Weeks 0–2 of v2 are built and still apply.
> Evidence base for v2 choices: `../reports/RL browser game design research.md`. Methods added in v3 (multi-agent PPO, MAP-Elites, language-conditioned agents) still need the same source check before we cite them in public.
> Rule for this document: anything not measured yet is a **target** or an **estimate**, never a result.

---

## 0. What changed from v2, and the one rule that keeps it finishable

| v2 | v3 |
|---|---|
| One 24×24 district | A 72×72 world of 9 named districts, with three height levels |
| 1 human, plus Tallow or Wick | **2–4 humans in a room**, peer-to-peer, plus a full AI cast |
| Shades scripted | **Every AI character is trained.** Each one uses a method that fits its role. |
| No language | **NLP:** you can give Wick typed commands, and characters pick in-character lines with a learned ranker |
| Grey-box art | Full art direction, a designed character sheet for each character, and a new home page |
| 8 weeks | 14 weeks (estimate) |

**The vertical-slice rule.** One district has to be finished to launch quality first: its art, its cast, multiplayer and evaluation. Only then do we build the other eight. If time runs out, we ship a finished slice rather than nine half-built districts. This rule overrides everything below.

---

## 1. What we are building, in one paragraph

**Lanternfall: The Drowned Market** is a browser game for 1–4 players. Each dusk a market rises from the flooded city of Vell, held up by its lanterns. If enough lanterns are still lit at dawn, it survives another night. If they go out, it sinks a fathom deeper. You and your friends are Keepers of the Lamplighters' Guild. You carry embers through canals, rooftops and alleys to keep the lights burning. You share the market with a cast of characters, and **each one's behaviour comes from its own training**:

- the Ink Matron and her Shades want the market drowned;
- Snuff steals;
- the Fence trades with anyone;
- Tallow competes with you for glory;
- Wick, an apprentice lantern sprite, helps you and understands what you type to it.

Every brain is trained offline in PyTorch on a laptop and runs live in the browser. Each one is tested on maps, scenarios and players it never saw during training. Each brain is versioned, and the /lab page shows exactly how it was made and how it scored.

---

## 2. Story and theme

### 2.1 The world
Vell was a canal city that sank in a single night. Its people moved up onto rafts, rooftops and bell towers. The lamplighters found that lantern-light makes the old market float. Every dusk it rises out of the black water, dripping, and the stalls open by lantern glow. At dawn it settles back. Each night with too few lanterns lit, it settles lower.

Below the water lives the **Ink Matron**, the dark that drowned Vell. Her Shades come up through drains and canal steps to drink the light.

### 2.2 Story nights (the campaign)
There are nine nights, one per district. Each night introduces one character or mechanic. All of them can be played solo with AI, or co-op in a room.

| Night | District | Introduces | Story beat |
|---|---|---|---|
| 1 | Clock Square (hub) | Embers, lanterns, Wick | Wick is assigned to you as an apprentice |
| 2 | Lantern Row | Shades | The first Shades rise from the drains |
| 3 | Canal Walk | Bridges, boats, the bell tool | Bridges are chokepoints, and the bell lures Shades away |
| 4 | Spice Alley | Snuff | Embers go missing |
| 5 | Fence's Wharf | The Fence and trading | Tools cost embers. The Fence also sells to Snuff. |
| 6 | Bell Rooftops | Height and ladders | Shades can't climb, but roofs have no ember carts |
| 7 | Moth Gardens | Tallow | A rival who lights lanterns for their own glory |
| 8 | Cellar Vaults | The underground level and smoke | Embers are plentiful down there, and so is the dark |
| 9 | The Sunken Bell | The Ink Matron | She commands the Shades directly |

After the story: **Endless Nights** (random seeds, with the Warden setting difficulty), **Race** (a team against Tallow's team), the **Daily Market** (the same seed for everyone, with ghost replays), and **Train Your Moth**.

### 2.3 Tone
Cosy and eerie, never grim. Nobody dies: being caught means a short stun and the loss of the embers you carry. The danger is that the market sinks, not that you do.

---

## 3. Players and modes

| Mode | Humans | AI | Why it exists |
|---|---|---|---|
| **Story nights** | 1–4 | Full cast | The main game, teaching one system at a time |
| **Rooms** (live) | 2–4, P2P | Bots fill empty Keeper slots | Real multiplayer at ₹0 |
| **Race** | 1–2 vs Tallow's team | Tallow, Shades | Competitive hook and the Elo ladder |
| **Endless** | 1–4 | Warden-matched cast | Replayability and the main data source |
| **Daily Market** | 1 (async) | Ghosts of others | Multiplayer feel for solo players |
| **Train Your Moth** | 1 | Your personal moth (behaviour cloning in the browser) | On-device learning; never touches the official model |

No signup and no paywall. A first-time visitor is playing within 15 seconds.

---

## 4. World and layout

### 4.1 Size and structure
- **72×72 cells**, built as **3×3 districts of 24×24**. Every district is generated from its own seed and its own identity rules (§4.2). District edges connect through gates, bridges and canal channels.
- **Three height levels:** water/cellar (0), street (1) and rooftop (2).
  - You change level only on ramp, ladder or stair cells.
  - Shades cannot use ladders, so roofs are safe, but they have no ember carts.
  - Rays and line of sight stop at higher cells.
- **Training on parts of the world.** Agents see only their surroundings (§7.1), so training starts on single districts and moves up to 2×2 and then 3×3. We still have to show that a policy trained on districts transfers to the full map; §7.5 tests this.

### 4.2 Districts
| District | Layout signature | Gameplay identity |
|---|---|---|
| Clock Square | Open plaza and the Lamp Tower | Hub, safe start, Keeper spawns |
| Lantern Row | Long straight lanes | Fast routes, easy to chase on |
| Canal Walk | Water cut by 1–3 bridges | Chokepoints and boats |
| Spice Alley | Narrow and twisting, dense stalls | Ambush ground; Snuff's home |
| Fence's Wharf | Piers and stacked crates | Trading post |
| Bell Rooftops | Mostly level 2, joined by ladders | Safe high routes, scarce embers |
| Moth Gardens | Hedges and wide lantern beds | Many lanterns; Tallow's home |
| Cellar Vaults | Level 0 corridors under the streets | Ember-rich and dark |
| The Sunken Bell | Ring around a flooded bell | The Matron's arena |

### 4.3 Items and accessories
- **Tools** (one slot; the Fence sells them for embers):
  - **Hook:** lights a lantern from 2 cells away.
  - **Bell:** draws Shades to a spot for 10 s.
  - **Smoke:** blocks line of sight in a 3×3 area.
  - **Oil:** doubles a lantern's burn time.
- **Cosmetics** (no gameplay effect, no ML): cloak colours, hats, lantern-pole tops and cart banners, unlocked by finishing story nights.
- **Pings:** players don't chat in free text. They use quick pings ("embers here", "help", "Shade!", "going up") through the wheel or keys. This avoids moderating public text and gives agents a clean signal to read.

### 4.4 Core loop
1. **Gather** embers at glow-carts. You can carry up to 3.
2. **Light** lanterns. A lit lantern scores, makes a safe zone and dims over time.
3. **Trade** embers for tools at the Fence.
4. **Defend:**
   - Shades drink dim lanterns and steal carried embers.
   - Snuff steals from carts and from Keepers who are alone.
   - The Matron coordinates the Shades.
5. **Dawn:** the market's height changes with the lanterns still lit. The dawn card shows scores, every AI's brain version and the seed. Its options are [Rematch], [Swap brain] and [How was it trained? → /lab].

---

## 5. Cast: design sheets

Design rules for every character:
- an **instantly readable silhouette** from the top-down camera;
- **non-humanoid** for all AI characters, so nobody mistakes them for players;
- **one signature colour** each;
- **motion that shows the trait** (Snuff darts, the Fence shuffles, Wick hops);
- all designs original.

| Character | Role | Silhouette and look | Signature colour | Motion and readability | Trait vector (§7.3) | Reacts to |
|---|---|---|---|---|---|---|
| **Keeper** | You (1–4) | Short, hooded cloak, lantern on a pole, no visible face | Player-chosen cloak, ember amber light | Bob and sway; pole tilts toward the move direction | Human | — |
| **Wick** | Ally apprentice | Paper-lantern body on thin stilt legs, flame inside | Kiln orange; flame hue shows its brain version | Hops; flame flares when it understands a command | Helpful, brave-ish | Your commands, your danger, your pings |
| **Tallow** | Rival | Plump moth, translucent amber wing panes, dust trail | Tallow teal on amber | Lazy loops that turn sharp when racing | Competitive | Your routes and the lanterns you claim |
| **Shades** | Villain swarm | Ink puddles with two pale eyes; stretch toward light, flatten in bright light | Ink #0D0B14, pale eyes | Pool and slide; eyes turn to their target | Hunting (team) | Lone Keepers, dim lanterns, carried embers |
| **The Ink Matron** | Villain boss | A towering ink wave with many eyes, rising from the Sunken Bell | Deep ink with a violet rim light | Slow swells; eyes track the districts she is targeting | Strategic | Where the Keepers are thin, which lanterns are dim |
| **Snuff** | Thief | Small soot imp with a long snuffer hat and a sack | Soot grey, ember-red eyes | Darts, freezes, peeks round corners | Sneaky, cowardly | Unwatched carts, lone Keepers; flees groups |
| **The Fence** | Neutral merchant | Hermit crab whose shell is a stacked market stall | Moss green and brass | Shuffles sideways; claws rub when prices rise | Greedy | Demand: raises prices when everyone wants smoke |
| **The Warden** | Director | Owl silhouette on the Lamp Tower clock | Paleeye on indigo | Head turns toward whoever is struggling | — | Each room's skill estimate |

Each character gets a one-page sheet in `docs/art/` covering front and top views, a colour swatch, a pose set and an animation list. Each sheet is approved before modelling starts.

---

## 6. Visual direction, home page and theme

### 6.1 Art direction: "a lantern-lit diorama"
- **Style:** stylised low-poly with hand-painted gradients. It is not voxel and not realistic. The world reads like a toy diorama floating on black water.
- **Colour:**
  - The base palette stays: night indigo #1B1838, deep teal #1F5C63, moss #5A8F6A, ember amber #FFB347, kiln orange #FF7A3D, ink #0D0B14, pale eye #E8E6FF, tallow #63E6D2, haze #E58FA0.
  - Warm light against cool shadow is the whole look.
  - A colour grade per night phase: amber dusk → violet → ink-black before dawn.
- **Lighting:**
  - lanterns are the only real light sources;
  - selective bloom on emissive surfaces only;
  - baked AO on the kit;
  - fog matched to the sky;
  - water that reflects lantern light with a cheap screen-space trick, plus ripples where Shades rise.
- **Post-processing** with `@react-three/postprocessing` (free): bloom, a vignette, and tone mapping (AgX or ACES, whichever looks better in a side-by-side test). Tilt-shift depth of field is used only on the home page.
- **Game feel:**
  - squash and stretch;
  - hitstop on stuns;
  - ember particles;
  - lantern ignition flares;
  - a camera ease at dawn as the market rises or sinks.
- **Readability before beauty.** Every effect gets a Low-preset fallback. Colour-blind-safe role markers use a shape plus a colour, never colour alone.

### 6.2 Home page
1. **A live 3D hero:**
   - the market rises out of the water at dusk;
   - a slow camera dolly;
   - lanterns light up one by one.
   - The characters in the hero run **real trained brains** live. It is a demo, not a video.
2. **A title lockup** with the logo wordmark (Fraunces) and the subtitle *The Drowned Market*.
3. **Primary actions:** Play story, Join a room, Endless.
4. **"Meet the cast":** one card per character with its design, role and *how its brain was trained*. Each card links to its /lab page and model card.
5. **"How the AI learned":** a short scroll story with real training curves and the Elo ladder, drawn from `eval/results.json`, never typed in by hand.
6. **The honesty rule,** the data and privacy summary, and credits.

### 6.3 Audio
- Procedural WebAudio for the drone and chimes, as in v2. Character sounds: Shade sighs, Snuff's patter, the Fence's clicks, the Matron's deep swell.
- Any recorded sounds must be CC0, or CC-BY with credit, and are logged in `CREDITS.md`.

### 6.4 Pipeline (₹0)
| Step | Tool | Rule |
|---|---|---|
| Concept and sheets | Krita (free) or paper | One page per character, approved before modelling |
| Model | Blender (one pinned version) | Low-poly, modular kit on a 1 m grid |
| Material | One palette texture plus gradient ramps | Principled BSDF only; bake procedurals |
| Animation | Procedural in code, plus shape keys exported as morph targets | No rigging unless a character really needs it |
| Export and optimise | glTF 2.0 → `gltf-transform optimize` (meshopt) | Record sizes before and after |
| Props | Kenney (CC0) only if needed; Quaternius only with its licence terms honoured | Everything listed in `CREDITS.md` |
| Avoid | Mixamo, AI-generated meshes, anything that resembles an existing game's art | |

**Budgets (targets to measure):** ≤150 draw calls, ≤150k triangles on screen, ≤6 MB of 3D assets after compression, 60 fps p50 on the author's laptop, ≥30 fps on a mid-range phone at Low.

---

## 7. The ML system

### 7.1 Environment v2 (one spec, two languages)
- `env_spec.json` v2 adds districts, height, tools, roles and pings. The Python reference sim and the TypeScript twin both read it, as in v1, and golden-file parity tests run in CI.
- **Observation** (egocentric, the same layout for every role):
  - an **11×11 local patch** with channels for height, walls, water, lantern light and owner, carts, each role's agents, Shades, items and pings;
  - plus scalars: carry, tool, night fraction, team score delta, and a role one-hot.
  - Size-independence is why the patch is local: the same network works on any world size.
- **Actions:** Discrete(8): stay, N, S, E, W, interact, use tool, ping. The Matron is the exception (§7.2).
- **Network family:**
  - a small conv encoder over the patch, followed by an MLP;
  - a GRU where memory matters;
  - entity attention for the Matron.
  - Everything is small enough for CPU training and a hand-written TypeScript forward pass.
- **Speed gate (Week 3):** v1 runs at about 1.6K steps/s on the author's laptop. v2 needs a vectorised numpy step and multiprocess environments. Training budgets are set only after this benchmark.

### 7.2 Each character's training (different by design)

| Character | ML category | Method | Trained against / with | What it learns |
|---|---|---|---|---|
| **Tallow** | RL → self-play → adaptation | PPO, then a self-play league with an Elo ladder, then a GRU policy | Past checkpoints, scripted styles, the human model | Racing routes; switching strategy mid-night by opponent style |
| **Shades** | **Multi-agent RL** | MAPPO-style: shared actor weights, critic sees the whole team during training only (Yu et al., 2022) | A population of Keepers: scripted, PPO and the human model | Flanking, cutting bridges, splitting to chase lone Keepers |
| **The Ink Matron** | **Hierarchical RL with attention** | A high-level policy that every 10 ticks assigns each Shade a target district or Keeper. It attends over a variable number of entities. PPO with the Shades frozen, then joint fine-tuning. | Same Keeper population | Where to send Shades: weak points and dim districts |
| **Snuff** | **Trait-conditioned RL** | One PPO policy with a trait vector input (greed, courage, sociability) and a reward that is a weighted sum of trait terms | Keepers of all kinds | Stealing from unwatched carts and fleeing groups; the vector sets *how* cowardly |
| **The Fence** | **Trait-conditioned RL plus a contextual bandit** | Movement and trading posture from the trait policy. Prices from a Thompson-sampling bandit that adapts **only within a night** and resets at dawn. | Demand from players in that night | Raising prices on tools in demand, staying where business is |
| **Wick** | **Human-aware RL plus language conditioning** | PPO trained with the behaviour-cloned human model as partner (Carroll et al., 2019, applied to a new game). The policy also takes a **command embedding** (§7.4). | The human model, scripted partners, itself | Helping the way real people play; following typed commands |
| **Human model** | **Imitation learning** | Behaviour cloning on consented, replay-verified runs | — | How real Keepers actually play; used as a training partner and opponent |
| **Background crowd** (stretch) | **Quality-diversity** | MAP-Elites over trait vectors (Mouret & Clune, 2015) | Keeper population | A spread of visibly different behaviours for Endless and the Daily Market |
| **The Warden** | Rating and matchmaking | Elo-style skill estimate, picks real checkpoints aiming for about a 50% success rate | — | Difficulty without faked numbers |
| **Your moth** | On-device learning | Behaviour cloning in a Web Worker | Your own runs | Your style; stays on your machine |

**Trait vectors.** One shared, trait-conditioned network serves Snuff, the Fence and the crowd. Training samples many trait vectors, and each character ships with a fixed vector. The reward terms are:
- embers stolen or banked;
- distance kept from Keepers;
- new cells explored;
- time spent near allies;
- trades made.

### 7.3 Intense training, made measurable
For every character:
1. **Curriculum:** one district → 2×2 → the full world; a few Shades → full waves; scripted partners → the population.
2. **Population and randomisation:**
   - map seeds from the train range only;
   - partners and opponents drawn from a population (scripted, PPO, the human model, past checkpoints);
   - randomised trait vectors;
   - simulated network delay of 0–2 ticks in room settings.
3. **Five training seeds per method.** We ship the median run, not the best.
4. **A scenario suite (the "cases").** Each character gets 10–20 named, seeded starting states. Examples:
   - Shades: "lone Keeper on a bridge" and "Keepers split across two districts";
   - Wick: "player idle", "player in danger", "conflicting commands";
   - Snuff: "cart guarded by two Keepers".
   
   Each case has a pass threshold. **A release must not regress on any case** (the regression gate).
5. **Budgets** in environment steps per character, set after the Week 3 benchmark and recorded in each model card.

### 7.4 NLP and deep learning in the game
All of these models are small, trained by us, and run in the browser. **No LLM API at runtime.** That keeps it ₹0, fast and fully evaluable.

1. **Commanding Wick (language → goal).** You type or say "guard the north bridge", "follow me", "get embers from the wharf" or "light the rooftops".
   - A small text encoder (character n-grams plus a tiny transformer) maps the text to an **intent** (follow, guard, fetch, light, flee, wait) and **slots** (district, landmark, target).
   - The intent and slots become the command embedding Wick's policy is conditioned on.
   - Training data:
     - templated commands;
     - paraphrases written by the team;
     - later, opted-in commands from playtesters (the text stays local unless the player opts in).
   - **Evaluation:** a held-out set of paraphrases written by people who wrote none of the training data. We report intent accuracy, slot F1 and calibration.
   - Below a confidence threshold computed live, Wick shows a confused look and asks for a ping instead.
   - Voice input through the browser's Web Speech API is optional, and it is labelled as the browser's speech recognition, not ours.
2. **In-character lines (ranking, not generation).** Each character has a hand-written bank of short lines.
   - A learned ranker picks the line that fits the event and state, for example Snuff after a theft while being chased.
   - **Evaluation:** a blind preference test of ranker vs random line choice.
3. **Stretch:** a tiny character-level generative model for Shade whispers. This is pure flavour and labelled experimental.
4. **Deep learning in the agents:**
   - conv encoders over the local patch;
   - GRU memory (Tallow and Wick);
   - entity attention (the Matron).
   - Each one has a TypeScript forward pass with parity tests against PyTorch.

### 7.5 Evaluation protocol (the portfolio signal)
- **Seeds:** train 0–49,999; validation 50,000–50,999 for checkpoint selection; test 100,000–100,999, touched once per release.
- **Statistics:** IQM with bootstrap 95% CIs (`rliable`), paired per-seed differences, all training seeds shown.
- **Per character:**
  - win/score against the scripted baseline;
  - the scenario suite pass rate;
  - **a personality test**: behaviour metrics that must match the trait. For example, Snuff keeps more distance from groups than the crowd average, and the Fence's prices respond to demand.
- **Transfer test:** a policy trained on districts, scored on the full world vs a policy fine-tuned on the full world.
- **Humans:**
  - **headline:** blind Wick v1 (self-play) vs v2 (human-aware) in rooms, with players who contributed no training data. Primary metric (pre-registered): team lanterns lit per night, v2 − v1, with a 95% CI;
  - secondary: partner rating, command success rate, and a "which character was which?" identification test for the traits.
- **Model cards** for every brain, generated from `eval/results.json`.

### 7.6 Data loop (consent first; built in Week 2)
Opt-in only. Runs are replay-verified, then filtered, then snapshotted with a data card. Retraining is offline, behind the regression gate. **Public models never learn directly from live play.** The one exception is the Fence's price bandit, which is bounded to a single night and resets at dawn. Details are in `docs/DATA.md`.

### 7.7 Browser inference budget
About 30 agents decide 5 times per second. Target: total inference ≤4 ms per tick in a Web Worker on the author's laptop. Shades share one batched forward pass.

---

## 8. Multiplayer architecture (₹0)
- **Transport:** WebRTC peer-to-peer through Trystero (public signalling), with a free TURN relay as fallback. Rooms hold 2–4 players.
- **Deterministic lockstep:** every peer runs the same integer sim and only inputs travel. The **host computes AI actions and broadcasts them as inputs**, so floating-point differences between browsers can't desync the game.
- **Desync detection:** state hashes (already built) are compared every 25 ticks. On a mismatch, the host sends a snapshot.
- **Feel:**
  - A 5 Hz tick plus 1–2 ticks of input delay would feel sluggish.
  - Your own Keeper is therefore predicted locally (visual only) and reconciled with the confirmed state.
  - We test whether 10 Hz is needed in Week 7.
- **Join and leave:** join mid-night as a bot-controlled Keeper takes over. A leaving player hands over to a bot. A host migration is a stretch goal.

---

## 9. Tech stack

| Layer | Choice |
|---|---|
| Web | Next.js static export, TypeScript strict, Tailwind |
| 3D | React Three Fiber, drei, `@react-three/postprocessing` |
| Sim | TypeScript twin of the Python reference; fixed tick; renderer interpolates |
| Inference | Hand-written TypeScript forward passes (MLP, conv, GRU, attention, text encoder) in a Web Worker |
| Training | Python, PyTorch CPU, Gymnasium/PettingZoo, CleanRL-style PPO, `rliable`; Kaggle/Colab free tiers as overflow (weekly limits) |
| Multiplayer | Trystero WebRTC, deterministic lockstep |
| Backend | Cloudflare Pages + one Worker + D1 (built in Week 2) |
| MLOps | GitHub Actions: guards, parity, tests, eval, model cards, data job |

---

## 10. Milestones (estimates; part-time)

| Week | Milestone | Ends with |
|---|---|---|
| 0 ✅ | Clean slate | Legacy tag, AUDIT.md, static site, CI guards |
| 1 ✅ | Simulation twins | Python/TS sims, parity tests, benchmark |
| 2 ✅ | Grey-box and data loop | /play, opt-in logging, Worker + D1 |
| 3 | Sim v2 | env_spec v2 (districts, height, tools, roles, pings), parity v2, vectorised env, **speed benchmark → training budgets** |
| 4 | Training harness and Tallow PPO | Multi-seed runs, scenario-suite runner, `results.json`, TS forward pass (conv + MLP) |
| 5 | Shades (multi-agent) | MAPPO-style Shades, Keeper population, first /lab page |
| 6 | **Vertical slice: art** | Canal Walk at final quality; Keeper, Wick, Tallow and Shade models; home page v2 |
| 7 | **Vertical slice: rooms** | 2–4 player lockstep, desync tests, local prediction; playtest with friends |
| 8 | Snuff and the Fence | Trait-conditioned policy, price bandit, personality tests |
| 9 | Wick understands you | Command intent model, language-conditioned Wick, line ranker |
| 10 | Learning from humans | BC human model, Wick v2, villains retrained against it, regression gate live |
| 11 | The Matron and the league | Hierarchical attention Matron; Tallow league, Elo, GRU |
| 12 | The full world | Remaining districts' art, story nights 1–9 |
| 13 | Human evaluation | Blind Wick test, trait identification test, model cards, /lab complete |
| 14 | Launch | Accessibility, performance, README, video, v1.0 |

**Cut order if time runs out:** crowd (MAP-Elites) → Shade whispers → voice input → Train Your Moth → districts 7–9 (story ends at Night 6) → GRU Tallow → Matron (Shades alone). **Never cut:** parity tests, the evaluation protocol, honesty guards, consent, the finished vertical slice.

---

## 11. Risks and mitigations

| Risk | Mitigation |
|---|---|
| **Scope:** this is a large plan | The vertical-slice rule (§0) and the cut order (§10). Each week ends with something playable. |
| **Environment too slow** for multi-agent training on a CPU | Week 3 speed gate: vectorise, train on districts, cut the world to 2×2 if needed |
| **Multi-agent training is unstable** | Shared weights, small teams first, scripted Shades kept as the fallback brain (labelled) |
| **Too few humans** for BC and evaluation | Logging has been live since Week 2. Recruit 20–30 testers; schedule room sessions; report real counts. |
| **Language model is too small** to understand varied commands | Narrow intent set, confidence threshold with a fallback, held-out human paraphrase test reported honestly |
| **Multiplayer lag** | Local prediction for your own Keeper; test 10 Hz; cap rooms at 4 |
| **Python/TS drift** | Spec plus parity suites block merges |
| **Data poisoning or privacy** | Replay verification, offline training, regression gate, opt-in, no PII, pings instead of free chat |
| **Art takes too long** | One district first; procedural animation; a shared kit |
| **Looks like another game** | Original story and cast, non-voxel diorama style, IP guard in CI, ask playtesters what it reminds them of |
| **Overclaiming** | Claim measured deltas only. No "first" or "best" claims without a survey. |

---

## 12. Success metrics (targets, not results)
- **ML:**
  - every trained character beats its scripted baseline on test seeds (paired CI excludes 0);
  - scenario suites pass;
  - personality tests separate the traits;
  - the Wick v2 − v1 delta is reported with a CI, whatever its sign;
  - command intent accuracy on held-out human paraphrases is reported;
  - a clean clone reproduces `results.json`.
- **Game:**
  - ≥80% of playtesters finish Night 1 unaided;
  - ≥3 of 5 play a second night;
  - rooms with 3+ players complete a night without desync.
- **Visual:** testers rate the look in a short survey; 60 fps p50 on the author's laptop; ≥30 fps on a mid-range phone at Low.
- **Recruiter test:** a non-technical person can say what each character's AI does after 60 s on the home page.

---

## 13. True resume bullet (fill the brackets from `results.json` only)
> Built **Lanternfall**, an original multiplayer browser game where every AI character is trained:
> - multi-agent PPO villains with a hierarchical attention commander;
> - a self-play rival on an Elo ladder of [N] checkpoints;
> - trait-conditioned NPCs validated by behavioural tests;
> - a partner trained with a behaviour-cloned human model that improved blind human team score by [Δ ± CI] and follows typed commands ([acc]% intent accuracy on held-out paraphrases);
> - deterministic P2P lockstep multiplayer, in-browser TypeScript inference with Python parity tests, and a consented, replay-verified data pipeline;
> - ₹0 stack.

---

## 14. Decisions for you (recommended defaults)
1. **Vertical-slice district:** *Default: Canal Walk*, which has the most interesting chokepoints.
2. **Headline experiment:** *Default: Wick v1 vs v2 with humans*, unchanged from v2.
3. **Player chat:** *Default: pings only*, no free text between players.
4. **Playtest pool:** 20–30 people, including at least 3 groups of 2–4 who can play rooms together. *Needed by Week 7.*
