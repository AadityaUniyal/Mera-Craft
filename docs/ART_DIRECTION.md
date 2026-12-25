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

## How to re-run the comparison

```
cd apps/web && npm run dev   # then open http://localhost:3000/art
```

The probe table and swatches are measured on load. The numbers above are from one browser and one GPU;
another machine's numbers may differ slightly, so check your own before relying on them.
