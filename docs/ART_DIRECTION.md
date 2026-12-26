# Art direction (Phase 6.3)

This page locks the look of the vertical slice before any Blender work starts (Phases 6.4–6.5).
It builds on `GAME_PLAN.md` §6.1: *a lantern-lit diorama*, warm lantern light against cool shadow,
readability before beauty. The test scene is the site's [`/art`](../apps/web/components/art/LookLab.tsx) page.

## The test scene

`/art` renders one corner of Canal Walk twice, side by side, under any two tone mappers:
- a stall;
- three lanterns: full amber, dim cyan and unlit;
- an ember cart;
- the canal and a bridge;
- the four slice characters as primitive blockouts: the Keeper, Wick, Tallow and two Shades.

You can switch the night phase (dusk, violet night, before dawn) and selective bloom (only values above 1.0 bloom).

Below the scenes, a **palette probe** runs in the visitor's browser and measures each tone mapper:
- **What is drawn:** each emissive palette colour at strengths 1, 2, 4 and 8 (1 is a lit surface, 8 is a bulb at full light).
- **How:** three.js's own tone-mapping operators, the same shader chunks the postprocessing `ToneMapping` effect uses.
- **What it reports:** each pixel is read back, giving the hue shift, the saturation kept and how often a colour clips to white.

## Decision: Khronos PBR Neutral tone mapping

The plan left open "AgX or ACES, whichever looks better in a side-by-side test". The test added a third
candidate, Khronos PBR Neutral, and it won. The criteria, in priority order:

1. **The palette stays what we painted.** The look depends on a handful of exact colours: ember, kiln, tallow, haze, moss.
2. **Lanterns never blow out to white.** A lantern's colour says whose it is.
3. **The darkest phase stays readable.**
4. **Saturation is kept.**

The probe's numbers, as the `/art` page showed them in Chrome on the author's laptop on 2026-12-25
(screenshot: [`art/palette-probe.jpg`](art/palette-probe.jpg)):

| Tone mapper | Mean hue shift | Warm lantern colours (ember, kiln) | Saturation kept | Clipped to white |
|---|---|---|---|---|
| ACES Filmic | 5.5° | 12.5° | 85% | 4% |
| AgX | 4.1° | 2.9° | 60% | 0% |
| **Khronos Neutral** | **2.2°** | 4.8° | 129%* | **0%** |

\* HSL saturation inflates as a colour approaches white. Neutral's figure above 100% means its bright
values stay colourful; it does not mean the palette is oversaturated at surface brightness.

**Why not each of the three:**
- **ACES Filmic:** rejected.
  - It shifts the warm lantern colours most (12.5°): amber drifts toward yellow, as the swatches show.
  - It is the only one that clips colours to white.
  - In the before-dawn phase it crushes the floor to black ([`art/ink-neutral-vs-aces.jpg`](art/ink-neutral-vs-aces.jpg)).
- **AgX:** a close second, but rejected.
  - It keeps warm hues best (2.9°) and lifts shadows most.
  - But it washes every colour toward grey even at surface brightness (60% saturation kept). Ember at ×1 turns brown, which works against a hand-painted palette.
  - See [`art/violet-aces-vs-agx.jpg`](art/violet-aces-vs-agx.jpg), [`art/dusk-aces-vs-agx.jpg`](art/dusk-aces-vs-agx.jpg) and [`art/ink-neutral-vs-agx.jpg`](art/ink-neutral-vs-agx.jpg).
- **Khronos Neutral:** chosen.
  - It has the smallest overall hue shift and no clipping.
  - Surface colours come out almost exactly as authored ([`art/violet-neutral-vs-aces.jpg`](art/violet-neutral-vs-aces.jpg)).
  - Its weaknesses: very bright kiln drifts toward salmon (4.8° on warm colours), and it does not lift shadows. The first is acceptable for bulbs. The second is handled in the grade and the character design (below), not by the tone mapper.

**What changed because of it:**
- `/play` now renders with Neutral (`MarketScene.tsx`).
- `CHOSEN_TONE_MAPPER` in `lib/art/look.ts` records the choice.
- The home page scenes still use the default (ACES) until the home page is rebuilt in Phase 6.7.

**Before-dawn grade.** With Neutral, the first ink grade made the floor nearly invisible. That
breaks "readability before beauty", because players must see the floor and the Shades. The grade now adds a
cool fill: hemisphere 0.6 (was 0.35), ambient 0.18 (was 0.1), lighter sky and ground colours. A cool
light lifts the shadows without competing with the warm lanterns.

**Open:** AgX still separates the black Shades from the dark floor better than Neutral. Phase 6.5 gives
the Shades their own readability cue instead: a pale ripple ring where they touch the ground (`GAME_PLAN.md` §6.1).

## Night phases (colour grades)

Defined in `GRADES` (`lib/art/look.ts`). Lanterns are the only real light in every phase. The grade
changes the sky, the fill and the background, never the lanterns.

| Phase | Mood | Background | Sky / fill | Key light |
|---|---|---|---|---|
| Dusk | Amber, the market rising | `#2e2140` | warm `#f2a46b` | warm, strongest |
| Night | Violet, the main play phase | night `#1B1838` | haze `#E58FA0` | cool lavender |
| Before dawn | Ink, highest tension | ink `#0D0B14` | cool `#4a4580` (lifted for readability) | faint |

## Character sheets

These are written design sheets plus primitive 3D blockouts in `components/art/Diorama.tsx`. They are not
painted concept art: the plan's Krita or paper sheets are still welcome, and the blockout screenshots are a
good base to sketch over. What is fixed here is each character's **silhouette, proportions, colour and
motion**, since those decide readability at game zoom. On a 24-cell board, one cell is about 30 px on a laptop screen.

Rules for every character:
- **Readable from the silhouette alone.** No two characters share an outline: a cone, a cylinder, a winged body and a flat dome.
- **Shape plus colour, never colour alone** (`GAME_PLAN.md` §6.1, colour-blind safety).
- **One emissive point per character at most**, besides lanterns: a lantern, a flame, a body glow or eyes. That keeps bloom meaningful.
- **Motion is procedural** (code), not rigged, unless a character really needs it.
- **Triangle targets** (to measure in Phase 6.5) come from the §6.4 budget of 150k triangles on screen.

### The Keeper (the player)
- **Role:** lights lanterns, carries up to 3 embers.
- **Silhouette:** tall coat cone, round head, a wide-brim hat, and a lantern pole held to one side. It is the tallest character, about 1.1 cells.
- **Colour:** coat in warm ochre `#c98a3a`, hat in dark brown, and an ember-amber `#FFB347` bulb on the pole.
- **Emissive:** the pole lantern only.
- **Carried embers:** up to 3 glowing beads above the head (already in `/play`).
- **Motion:** a light step bounce while walking. Stunned: squash down for the stun ticks.
- **Target:** ≤ 3k triangles.

### Wick (the partner)
- **Role:** co-op partner; later it follows typed commands (Week 9).
- **Silhouette:** a short wax-candle body (0.5 cells), two dark dot eyes and a flame on top. Small and round, so it reads as friendly next to the Keeper.
- **Colour:** cream wax `#efe3c8` and a kiln-orange `#FF7A3D` flame.
- **Emissive:** the flame, which flickers by scaling, not by changing colour.
- **Motion:** a waddle, and the flame leans against the direction of travel.
- **Target:** ≤ 1.5k triangles.

### Tallow (the rival moth)
- **Role:** races you for lanterns; its brain is trained (BC + PPO).
- **Silhouette:** a hovering body with four wings and two antennae. It is the only character that leaves the ground (it hovers at about 0.55), so it reads apart from the walkers.
- **Colour:** tallow cyan `#63E6D2`, with paler translucent wings.
- **Emissive:** a soft body glow. It is cyan and the lanterns are amber, so rival ownership reads by hue and by shape.
- **Motion:** fast wing flaps (about 10 Hz visually) and a slow vertical drift.
- **Target:** ≤ 2k triangles.

### Shade (the threat)
- **Role:** the dark; it steals carried embers and drains dim lanterns.
- **Silhouette:** a flat ink puddle (about 1.1 cells wide) rising into a low dome with two pale eyes. It is low and wide where everything else is tall or round.
- **Colour:** ink `#0D0B14`, slightly glossy, with pale-eye `#E8E6FF` eyes.
- **Emissive:** the eyes only. A Shade never emits light, because it is the absence of light.
- **Motion:** a slow breathing wobble; sated Shades shrink.
- **To add in 6.5:** a pale ripple ring at the puddle's edge, so Shades read against the dark floor in the before-dawn phase.
- **Target:** ≤ 1k triangles each (up to 9 on screen).

## The Canal Walk kit (Phase 6.4)

![/play with the Canal Walk kit, seed 21](art/play-canal-kit.jpg)

Built by a script, not by hand, so anyone can rebuild it and review it in a diff:
[`art/blender/build_canal_kit.py`](../art/blender/build_canal_kit.py) makes every piece from boxes and
cylinders on a 1 m grid (one cell = 1 × 1, street level at y = 0, origin at the cell centre). Colour comes
from one palette texture, shared with the characters (64 px wide, 4 px per colour row): a row per named colour, darker at the bottom of a piece and lighter at
the top (×0.55 to ×1.1). So the whole kit uses two materials, `Palette` and `Glow`, and each piece is
one draw call.

| Piece | Triangles | Where it goes (`lib/game/kitLayout.ts`) |
|---|---:|---|
| floor_a, floor_b | 60 each | every FLOOR cell; the variant and rotation come from a hash of the cell |
| canal_lip | 12 | each side of a street cell that touches WATER |
| bridge | 156 | BRIDGE cells, turned to cross the water |
| stall | 180 | the sim's pair of BLOCK cells with a lantern on the south side |
| crate / barrel | 24 / 84 | any other BLOCK cell |
| lantern_post | 132 | every lantern |
| lantern_bulb | 20 | inside each post's cage; coloured each frame by owner and light level |
| cart | 104 | every cart (its ember pips stay dynamic) |
| piling | 60 | about one VOID cell in three |

**Measured.** Numbers come from [`art/measure_kit.py`](../art/measure_kit.py), which reads the exported
GLB and checks its triangle counts against Blender's own, and from counting WebGL draw calls in `/play`:

| | Measured | Budget |
|---|---:|---:|
| Kit file (meshopt + quantized) | 29,460 bytes (from 70,392 raw; 28,956 before 6.5 added the character colours to the palette) | 6 MB for all assets |
| Draw calls per frame in `/play`, seed 21 | 44 | 150 |
| Triangles per frame in `/play`, seed 21 | 37,482 | 150,000 |

The frame numbers cover the whole scene, grey-box characters included, in one browser (Chrome, 2026-12-25).
Frame rate was not measured, because the browser pane was hidden and throttled; that is a 6.6 item.
Vitest (`kitLayout.test.ts`) checks the layout on six seeds: every piece sits on the cell type it was
made for, every floor is dressed once, and the scene's triangle total stays under budget.

**A bug worth remembering.** The first export showed pink pilings and black stalls: each face read the
mirrored palette row. Blender's pixel buffer and its UV v both start at the bottom row, and the script
flipped v as well. The fix is one line, but only a look in the game caught it, so look after every rebuild.

**Rebuild** (Blender 5.3.1, then gltf-transform through npx). Shared helpers (palette, shapes, export)
live in [`art/blender/kitlib.py`](../art/blender/kitlib.py), so the kit and the characters always share
one palette:

```
blender --background --factory-startup --python art/blender/build_canal_kit.py -- art/build/canal_walk_raw.glb art/build/blender_stats.json
npx --yes @gltf-transform/cli@4 optimize art/build/canal_walk_raw.glb apps/web/public/models/kit/canal_walk.glb --compress meshopt --texture-compress false --simplify false --join false --instance false --flatten false
python art/measure_kit.py art/build/blender_stats.json art/build/canal_walk_raw.glb apps/web/public/models/kit/canal_walk.glb apps/web/public/models/kit/canal_walk.stats.json
```

The characters use the same three steps with `build_characters.py`, `characters_raw.glb` and
`apps/web/public/models/characters/characters.glb`.

**Still to do.** The streets are dark in the before-dawn grade because the stone colour is the grey-box
one (`#4a4468`); check readability when 6.6 tunes the grades. Ramps, ladders and roofs keep grey-box
shapes until a district with roofs is dressed.

## Characters (Phase 6.5)

![/play race mode with the character models, seed 21](art/play-characters-race.jpg)

![/play co-op mode: the Keeper and Wick](art/play-characters-coop.jpg)

These are crops of the game at its normal zoom (one cell is about 30 px), not close-ups, because that is
where readability counts. [`art/blender/build_characters.py`](../art/blender/build_characters.py) builds
every character from the sheets above. [`components/play/Characters.tsx`](../apps/web/components/play/Characters.tsx)
draws them, and [`lib/game/motion.ts`](../apps/web/lib/game/motion.ts) holds all the motion as pure,
tested functions. Nothing is rigged, and motion never touches the simulation, so tick hashes are unchanged.

| Character | Triangles (target) | Silhouette | Motion |
|---|---:|---|---|
| Keeper | 396 + 36 bulb (≤ 3k) | coat cone, round head, wide hat, lantern pole | faces travel; step bounce with volume-keeping squash and stretch; deep squash while stunned |
| Wick | 146 + 56 flame (≤ 1.5k) | short candle with dot eyes | waddle; the flame flickers by scale and leans back while moving |
| Tallow | 216 + 4 × 36 wings (≤ 2k) | hovering moth body, four wings, antennae | hovers at about 0.55 cells; flaps at 10 Hz (2 Hz and sinking while stunned) |
| Shade | 122 + 72 eyes (≤ 1k) | flat ink puddle rising into a low dome | rises out of the puddle in 0.7 s when it appears; breathes; shrinks while sated; a pale ripple ring |
| Snuff | 204 | low hunched hood with a loot sack | skitters; flattens while stunned; stolen embers ride on the sack |
| Fence | 264 | robed trader with a turban and pack | sways; today's offer spins above in the tool's colour |

**Role markers.** Each lighter stands on a ground ring in its team colour, the same colour as the
lanterns it lights: amber for the Keeper, cyan for Tallow, kiln orange for Wick. Every character also has
its own outline, so no role depends on colour alone. In co-op, the Keeper's and Wick's rings are both
warm orange, since they share a team; they differ in shape (tall coat and hat versus a short candle).

**Measured** (seed 21, race mode, Chrome, 2026-12-26): 55.7 draw calls and 38,850 triangles a frame,
against budgets of 150 and 150k. The Shades are drawn as three InstancedMeshes (body, eyes, ripple),
whose 9 slots are always drawn, so the Shade cost is already the worst case. The characters file is
41,552 bytes (121,312 raw). Vitest checks the triangle targets and the motion functions
(`motion.test.ts`).

**Not yet good enough.** The Keeper's ochre coat reads as brown under the night grade, so at game zoom
you find the Keeper mostly by its ring and lantern. 6.6 should look at this together with the dark
streets. There is no close-up "turnaround" of the models yet; `/art` still shows the 6.3 primitive
blockouts.

## Game feel (Phase 6.6)

![/play mid-night on High, seed 21, race mode](art/play-feel-night.jpg)

All the timing and curves live in [`lib/game/feel.ts`](../apps/web/lib/game/feel.ts) as pure functions,
tested in `feel.test.ts`. The effects are drawn by [`components/play/Fx.tsx`](../apps/web/components/play/Fx.tsx).
Only one of them touches the game loop, and it is the hitstop.

| Effect | What it does | Numbers |
|---|---|---|
| Hitstop | When a Shade catches the Keeper, the session holds the next tick for a moment | 120 ms, taken from frame time before any tick runs; the tick sequence and hashes are unchanged (tested against the golden night) |
| Camera shake | A decaying shake on the same catch | 0.35 s, 0.18 world units at the start |
| Lantern flare | A ring and a burst of 10 embers when a lantern gets brighter | 0.6 s |
| Catch scatter | 14 embers fly off the caught lighter | from a pool that never allocates; the oldest ember is reused when it is full |
| Ambient embers | Embers drift off lit lanterns before dawn | High only |
| Dawn | The camera eases lower and closer while the lights and fog blend from the night grade to dawn; the result card waits until the move has played | 3 s move; card after 2.2 s (measured 2,250 ms in the browser) |
| HUD | Under the clock: lanterns lit by you, by Tallow (race) and dark | from `lanternTally`, refreshed at 10 Hz |

Effect randomness comes from its own xorshift generator (`fxRandom`), never from the sim's streams, so
effects cannot change a replay.

**Night grade fixes from 6.5.** The Keeper's coat gets a white emissive lift over its palette texture
(0.35), so it reads amber, not brown, under the night grade. The hemisphere light's ground colour is
raised to `#3a3560` at intensity 1.25, so the streets are less black. Wick now stands on a double ring,
so in co-op the Keeper and Wick differ by marker shape as well as body shape.

**Quality presets.** A Graphics switch on the start menu and the pause card picks High or Low. The choice is
kept in `localStorage` (`lanternfall.quality`).

| | High | Low |
|---|---|---|
| Device pixel ratio | 1–2 | 1 |
| Antialiasing | on | off |
| Ember pool | 320 | 64 |
| Ambient embers | on | off |
| Character point lights | on | off |

Antialiasing is fixed when the WebGL context is made, so changing quality remounts the canvas. The night
itself lives in the session, so it carries on.

**Measured** ([`scripts/fps_probe.mjs`](../scripts/fps_probe.mjs), results in
[`eval/render_perf.json`](../eval/render_perf.json), 2026-12-26). The probe plays seed 21 in race mode
and fast-forwards to tick 300, so lanterns are lit. It then records requestAnimationFrame intervals, draw
calls and triangles for 10 s. The browser is headless Chrome on this laptop's integrated GPU
(ANGLE (Intel, Intel(R) UHD Graphics (0x0000A7A8) Direct3D11 vs_5_0 ps_5_0, D3D11)), with a 1280×720 window.

| Run | Canvas | fps p50 | Frame ms p50 / p95 | Draw calls | Triangles |
|---|---|---:|---:|---:|---:|
| High, vsync, DPR 1 | 1262×624 | 59.9 | 16.7 / 16.8 | 60 | 45,400 |
| Low, vsync, DPR 1 | 1262×624 | 59.9 | 16.7 / 16.8 | 60 | 40,280 |
| High, uncapped, DPR 2 | 2524×1248 | 107.5 | 9.3 / 12.6 | 60 | 45,400 |
| Low, uncapped, DPR 2 | 1262×624 | 303 | 3.3 / 6 | 60 | 40,280 |

With vsync on, both presets sit at the display's 60 Hz, which hides any difference between them. The
uncapped runs show the headroom: at DPR 2, High uses about 9.3 ms of a 16.7 ms frame. Low
is about 2.8× faster, mostly because it renders a quarter
of the pixels. The two presets have the same draw calls: Low removes lights, which cost shader time, and
particles, which are one instanced mesh either way.

**Limits.** This is one machine with no phone, and headless Chrome, not a visible window. The frame time is
the interval between frames, so it includes the sim, the brains and rendering together. The night was
fast-forwarded, not played by hand. A slow phone is where Low matters, and it has not been measured.

## Home hero (Phase 6.7)

![The home page with the live hero, desktop](art/home-hero.jpg)

The hero is not a video. [`components/HeroScene.tsx`](../apps/web/components/HeroScene.tsx) plays a race night
in the visitor's browser with the `/play` renderer. Tallow and the Shades are the trained nets from
`public/models`, loaded and checked against their sha256 as in `/play`. The Keeper has no player, so it is
driven by the scripted stand-in from the Python golden files: a scripted lighter with 30% random actions
([`lib/game/attract.ts`](../apps/web/lib/game/attract.ts)). The hero only plays seeds 21 and 4711, the race
nights in `shared/golden/v2/play_shades.json`. `attract.test.ts` drives them through `GameSession.update`
with uneven frame times, as a browser does, and every tick's state hash, both action strings and both
scores match Python. A caption names each brain and shows the live scores and clock. If a net fails to load,
the scripted brain plays and the caption says so.

**Behaviour, checked in headless Chrome on the built site:**
- The hero starts after the page's load event and an idle moment.
- It stops drawing and ticking when scrolled out of view: the clock stayed at 2:36 for 3 s off screen and
  moved on once back.
- With `prefers-reduced-motion: reduce` it waits, paused at 3:00, until "Play the live night" is pressed.
- Watched for a whole night: seed 21 ended Tallow 65, Keeper 36, the golden's final scores. About 5 s later
  seed 4711 started on its own.
- On a wide screen the board sits right of the title, with a gradient behind the text. On a phone, the
  caption is smaller and the board sits behind the text.

The cast cards link to the Tallow and Shades sections of `/lab` (new `#tallow` and `#shades` anchors). Their
numbers are read from the model manifest, which `export_web_models.py` writes from the evaluation files.

**Shader warm-up.** A first visit has no compiled shaders. three.js links each program the first time it
draws with it, on the main thread, and that froze the page for about 1.1 s twice: once for the grey-box,
and again when the models arrived. This was profiled on fresh Chrome profiles, unthrottled. Now
`MarketScene` takes an `onCompiled` callback. The canvas stays paused until the kit and characters have
loaded (or 4 s have passed). It then compiles every material, including the hidden ones, with
`renderer.compileAsync`, which uses the browser's parallel shader compiler, and only then starts. Measured
the same way, the blocking time over 50 ms in the first 25 s fell from about 2.5 s to about 1.1 s. What is
left is creating the WebGL context and the first frame's uniform set-up. `/play` does not use the warm-up
yet.

**Lighthouse** ([`scripts/lighthouse_runs.mjs`](../scripts/lighthouse_runs.mjs), Lighthouse 13.9.1,
results in [`eval/lighthouse.json`](../eval/lighthouse.json), 2026-12-26). The page is the static export,
served locally. Each run uses a fresh profile and default settings, and the scores are the median of 3 runs.

| | Performance | Accessibility | Best practices | SEO | LCP | TBT | CLS |
|---|---:|---:|---:|---:|---:|---:|---:|
| Mobile (emulated phone, 4× slower CPU) | 75 | 100 | 100 | 100 | 0.93 s | 1,289 ms | 0.003 |
| Desktop | 99 | 100 | 100 | 100 | 0.26 s | 104 ms | 0.001 |

Before the shader warm-up and the favicon, a single mobile run scored performance 68 with 10.4 s TBT,
and a single desktop run scored 70. These were one run each, from the earlier build, and are not in the
results file.

**What these scores do not show.** Lighthouse measures loading. The hero starts after load and after its
shaders compile, so much of its running cost can fall after Lighthouse stops measuring. The running cost is
measured in the game-feel section above, in `/play`: about 9 ms a frame on High at DPR 2 on this laptop.
Mobile performance (75) is held back by total blocking time. On Lighthouse's simulated phone, loading three.js
and setting up the scene still blocks the main thread for about 1.3 s. No real phone has been measured.

## How to re-run the comparison

```
cd apps/web && npm run dev   # then open http://localhost:3000/art
```

The probe table and swatches are measured on load. The numbers above are from one browser and one GPU;
another machine's numbers may differ slightly, so check your own before relying on them.
