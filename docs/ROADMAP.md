# Roadmap: Weeks 5–14 in small phases

`GAME_PLAN.md` §10 gives one line per week. This file breaks each week into **phases small enough to
finish, check and commit on their own**. For every phase it states what changes in **how the game works**, what
changes in **how it looks**, and what **done** means. Weeks are estimates for part-time work.

## Rules for every phase

1. One phase is one commit (sometimes two), pushed to `week-0-clean-slate` when its checks pass.
2. The checks before each commit:
   - the parity goldens (`make_golden*.py --check`);
   - pytest for the touched area;
   - vitest;
   - `tsc`, `next lint`;
   - `scripts/guards.sh`;
   - for visual phases, a browser check of the changed page.
3. Every number on the site or in the docs comes from a script's output file. None is typed by hand.
4. When a phase does not reach its "done" line, we record what happened. A shortfall gets an honest note,
   not a quietly lowered bar.

## Where things stand (2026-12-25)

**How it works.**
- Sim v2 runs in Python and TypeScript, and the parity tests hold.
- Tallow has a trained brain: BC + PPO, on 1,000 test maps. Its scores are on `/lab`.
- The Shades have a trained team brain (Phase 5.4, 2026-12-26): both critics beat the hand-written Shades on the
  test split, and the decentralised critic beats MAPPO's centralised one.

**How it looks.**
- `/play` is a grey-box 3D night.
- **It still runs sim v1 with scripted AI.** None of the trained brains is in the game yet. This is the
  biggest gap between the ML work and what a visitor can see, so Week 6 closes it first.

---

## Week 5: Shades (finishing)

| Phase | Works | Looks | Done when |
|---|---|---|---|
| 5.1 ✅ | Shade obs amendment, 5-action policy nets in TS | — | Goldens regenerated, tests pass |
| 5.2 ✅ | MAPPO trainer, Keeper population, Shade BC, eval script | — | 14 Shade tests pass |
| 5.3 ✅ | — | First `/lab` page (Tallow), training status on home cards | Builds from `eval/results.json` |
| 5.4 ✅ | Test evaluation: 300 nights per population | `/lab` Shades section | Done: both methods beat the hand-written Shades on train and held-out Keepers; the decentralised-critic ablation beats MAPPO by about 1.1 reward per night, the reverse of the hypothesis. Details in [`TRAINING.md`](TRAINING.md#week-5-the-shades-a-hunting-team) |

---

## Week 6: Vertical slice, part 1 (trained brains in a good-looking district)

| Phase | Works | Looks | Done when |
|---|---|---|---|
| 6.1 ✅ | `/play` moves to **sim v2**, on one district (Canal Walk) | Same grey-box, new layout (height, bridges, tools) | A seeded night's state hash in the browser matches Python's |
| 6.2 ✅ | **Trained Tallow in the browser** (race mode): the median PPO run, exported by `export_web_models.py` to `public/models/` with a sha256 manifest, checked again in the browser; scripted AI is the fallback | A "trained brain / scripted" badge | Done: three golden nights match torch on every action and tick hash, in Vitest and in a real browser. Smallest top-two logit gap on those nights: 0.0028. One decision takes about 0.5 ms (p50, Node), so it runs on the main thread: a Web Worker would add an async hand-off and a determinism risk to save under 2 ms of a 200 ms tick |
| 6.2b ✅ | The trained Shades in the browser, both modes: `local_seed1` (picked by `export_web_models.py` from `eval/shades_results.json`), sampled with a portable random stream; run records v3 name the Shade brain | A Shades badge beside Tallow's | Done: four golden nights (race with Tallow, co-op with Wick) match Python on every tick's hash in Vitest, and seed 21 in Chrome; smallest CDF margin 9.8e-5. On 1,000 validation nights the portable sampler scores +0.38 [−0.003, +0.76] Shade reward against torch's sampler (`eval/shade_sampler_check.json`). Not checked: how it looks, as the browser window was hidden |
| 6.3 ✅ | — | **Art direction lock**: the `/art` lighting test (two tone mappers side by side, three night phases, selective bloom, a palette probe measured in the browser) and written character sheets for the Keeper, Wick, Tallow and a Shade, with 3D blockouts | Done: Khronos PBR Neutral chosen over ACES and AgX, with reasons, numbers and screenshots in [`ART_DIRECTION.md`](ART_DIRECTION.md); `/play` uses it |
| 6.4 ✅ | Static streets, bridges, stalls, lantern posts and carts in `/play` come from the kit, one instanced mesh per piece; grey-box is the fallback if the file fails to load | **Canal Walk kit** in Blender: a modular 1 m grid kit and a palette texture, exported as glTF and run through `gltf-transform` | Done: 11 pieces, 912 triangles, 29 KB with meshopt. In `/play` (seed 21, Chrome): 44 draw calls and 37.5k triangles a frame, against budgets of 150 and 150k. Details in [`ART_DIRECTION.md`](ART_DIRECTION.md#the-canal-walk-kit-phase-64) |
| 6.5 ✅ | Characters in `/play` come from `characters.glb`, with grey-box as the fallback; motion never touches the sim | **Character models** with procedural animation (squash and stretch, Shades rising with ripples); role markers use shape plus colour | Done: six characters, each under its triangle target; race and co-op screenshots at game zoom in [`ART_DIRECTION.md`](ART_DIRECTION.md#characters-phase-65). 55.7 draw calls and 38.9k triangles a frame. Open: the Keeper's coat reads as brown at night (for 6.6) |
| 6.6 ✅ | Game feel: hitstop on stuns, a dawn camera move | Ember particles, lantern flares, a HUD (embers, lanterns, clock), a Low preset | Done: 59.9 fps p50 on High and 59.9 on Low with vsync (Intel UHD, Chrome); uncapped at DPR 2, High 107.5 fps (12.6 ms p95) and Low 303. Numbers in [`eval/render_perf.json`](../eval/render_perf.json), method in [`ART_DIRECTION.md`](ART_DIRECTION.md#game-feel-phase-66). The Keeper's coat now reads amber |
| 6.7 ✅ | The home hero runs the **real** brains live | Home page v2: hero, cast cards linking to `/lab` | Done: the hero plays seeds 21 and 4711 with the trained Tallow and Shades against the golden's scripted Keeper, and matches Python on every tick (Vitest). Lighthouse, median of 3 cold runs ([`eval/lighthouse.json`](../eval/lighthouse.json)): mobile performance 75, accessibility 100; desktop 99 and 100. Details in [`ART_DIRECTION.md`](ART_DIRECTION.md#home-hero-phase-67) |

**Needs from you:** Blender installed (free). I can't check from here whether it is.

---

## Week 7: Vertical slice, part 2 (rooms for 2–4 players)

| Phase | Works | Looks | Done when |
|---|---|---|---|
| 7.1 ✅ | **Lockstep core, offline**: two sims in one tab, an input-delay queue, hash comparison every 25 ticks | Debug overlay | Done: the host decides every AI action and clients only replay frames. Over a simulated network with jitter, two players' inputs reproduce Python's state hash on every tick (seeds 21 and 4711). A changed number or a tampered frame is caught at the next check by both peers; with the check disabled, all five fault tests fail. Demo at `/lab/lockstep/`, design in [`NETCODE.md`](NETCODE.md) |
| 7.2 ✅ | Trystero WebRTC rooms with codes; the host computes AI actions and broadcasts them as inputs | Lobby screen (create or join a room) | Done: `/room/` creates or joins a room by code. Two headless Chrome tabs on one machine, over real WebRTC, finished a full night with 37 of 37 hash checks matched on both sides; held keys moved each player on both screens. Two seats for now (the district has two lighters). Untested across machines or networks. Details in [`NETCODE.md`](NETCODE.md#rooms-over-webrtc-phase-72) |
| 7.3 ✅ | Local prediction for your own Keeper, then reconciliation | — | Done: each screen draws its own Keeper ahead of lockstep, and the drawn Keeper walks back to the confirmed cell when a catch makes the prediction wrong. Felt latency, key press to drawn movement: with prediction, the next frame at both 5 Hz and 10 Hz (simulated); median 10–11 ms in two real tabs. Without it, median 467–533 ms at 5 Hz and 450–467 ms at 10 Hz. **5 Hz kept**: 10 Hz would make the night twice as fast and invalidate the trained brains, for little gain. Details in [`NETCODE.md`](NETCODE.md#prediction-and-the-tick-rate-phase-73) |
| 7.4 🟡 | A bot takes over when a player joins mid-night or leaves | Join and leave toasts | **Code done, playtest not run yet.** When the guest leaves, or sends nothing for 5 s, the host's night goes on with Tallow (race) or scripted Wick (co-op) playing their Keeper. A player who joins mid-night replays the night so far; the host checks the replay by hash. In tests the host's night after a takeover equals the one-player rules exactly. In three real tabs a closed tab was taken over after 5.6 s, came back in 2.7 s and played on to dawn with no desync. The host still cannot leave. Still to do: the playtest with friends, using the consent and questions in [`PLAYTEST.md`](PLAYTEST.md#rooms-playtest-phase-74) |

**Needs from you:** 2–3 people for the playtest.

---

## Week 8: Snuff and the Fence (personality from one network)

| Phase | Works | Looks | Done when |
|---|---|---|---|
| 8.1 | Sim spec amendment: Snuff, the Fence and trading, in Python, TS and goldens | Grey-box placeholders | Parity passes |
| 8.2 | **Trait-conditioned PPO**: a trait vector input and weighted reward terms | — | Training curves for 3+ seeds |
| 8.3 | The Fence's **Thompson-sampling price bandit**, reset at dawn | — | Beats fixed pricing on held-out demand, measured |
| 8.4 | **Personality tests**: each behaviour metric moves in the expected direction as its trait changes; scenario cases | `/lab` section | The test results JSON; failed cases are listed |
| 8.5 | Both run in `/play` | Models and animations (from the 6.4 kit style) | Screenshots |

---

## Week 9: Wick understands typed commands (NLP)

| Phase | Works | Looks | Done when |
|---|---|---|---|
| 9.1 | **Command dataset**: an intent label set, templates and paraphrases written by us (nothing scraped); split **by template** so test phrasings are never seen | — | A dataset card with counts and the split rule |
| 9.2 | **Intent model**: a bag-of-n-grams baseline, then a small CNN or transformer encoder; a TS forward pass | — | Accuracy and a confusion matrix on held-out paraphrases, against the baseline |
| 9.3 | **Language-conditioned Wick**: PPO with a command embedding as input | — | Follow rate per command, against an unconditioned Wick |
| 9.4 | A command box in `/play`; a ranker for Wick's reply lines | Wick's speech bubbles | A typed command changes Wick's behaviour in the game |

---

## Week 10: Learning from humans

| Phase | Works | Looks | Done when |
|---|---|---|---|
| 10.1 | Data job: replay-verify consented runs | — | A dataset card. **If there are too few runs, we say so** and narrow the scope |
| 10.2 | **BC human model**, split by *player*, not by run, so no player's data leaks into the test set | — | Action accuracy on held-out players |
| 10.3 | **Wick v2**, trained with the human model as its partner (Carroll et al., 2019) | — | Compared against a Wick trained with a self-play partner, both paired with the human model |
| 10.4 | Villains retrained against a population that includes the human model; **the regression gate runs in CI** | — | CI fails on a scenario regression (shown with a deliberate test) |

---

## Week 11: The Ink Matron and Tallow's league

| Phase | Works | Looks | Done when |
|---|---|---|---|
| 11.1 | An attention entity encoder (Python and TS) | — | Parity goldens |
| 11.2 | **Hierarchical Matron**: PPO with the Shades frozen, then joint fine-tuning | Matron model | Against Shades alone, on the same test nights |
| 11.3 | **Tallow league**: past checkpoints, an Elo ladder, a GRU policy | Elo chart on `/lab` | The ladder JSON; GRU against MLP |
| 11.4 | The Warden: matchmaking aimed at about a 50% success rate | A difficulty note in the HUD | A measured success rate in simulation |

---

## Week 12: The full world

| Phase | Works | Looks | Done when |
|---|---|---|---|
| 12.1–12.3 | Districts 2–9 in play, three per phase | Kit pieces per district | Each phase within the asset budgets |
| 12.4 | Story nights 1–9 (scripted goals on top of the sim) | Title cards, dawn transitions | Each night can be finished by the scripted Keeper |

The cut order in `GAME_PLAN.md` §10 applies here first: districts 7–9 go before any evaluation work does.

---

## Week 13: Human evaluation

| Phase | Works | Looks | Done when |
|---|---|---|---|
| 13.1 | Blind Wick test protocol: players can't tell which Wick they get | — | Protocol written **before** any data is collected |
| 13.2 | A trait identification test (can players name Snuff's personality?) | — | Results with confidence intervals, whatever they show |
| 13.3 | A model card per character | `/lab` complete | Every card number comes from a results file |

---

## Week 14: Launch

| Phase | Works | Looks | Done when |
|---|---|---|---|
| 14.1 | Accessibility pass (keyboard play, colour-blind markers, reduced motion) | — | An audit checklist with each issue fixed or listed |
| 14.2 | Performance pass on a mid-range phone | Low preset tuned | ≥30 fps measured, or the shortfall stated |
| 14.3 | README, a demo video, tag v1.0, deploy | — | The deployed site matches the tagged commit |

**Needs from you:** a Cloudflare account to deploy. You create it; I won't.

---

## Risks I see now

- **Scope.** 14 part-time weeks is tight. Weeks 6–7 (one finished district that people can play
  together with trained brains) matter more than Weeks 11–12. If time runs short, keep the vertical slice and
  the evaluation, and cut using the order in `GAME_PLAN.md`.
- **Training speed.** MAPPO runs at about 300 decisions/s on this laptop. Later characters need either
  smaller budgets, stated as such, or the free Kaggle/Colab tiers.
- **Human data.** Weeks 10 and 13 depend on real people opting in. Small numbers are reported as small
  numbers.
