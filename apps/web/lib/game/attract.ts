/**
 * Attract mode for the home page hero (Phase 6.7): a real night played live in the visitor's
 * browser by the real brains. Tallow (lighter 1) and the Shades are the trained nets shipped in
 * public/models, the same ones /play runs. The Keeper (lighter 0) has no player, so it is driven by
 * the scripted stand-in that training/scripts/make_golden_play_v2.py uses for the human: a scripted
 * lighter with 30% random actions, seeded with seed + 777.
 *
 * The hero only plays nights that are in shared/golden/v2/play_shades.json, so every tick of what
 * the visitor watches has a state hash that was checked against the Python reference
 * (attract.test.ts).
 */

import { ScriptedLighter } from "../sim2/brains";
import type { Sim } from "../sim2/sim";
import type { AgentBrain, ShadeBrain } from "./agents";
import { DAWN_PANEL_DELAY_MS } from "./feel";
import { GameSession } from "./session";

/** Race nights with a Python golden for the trained Tallow and the trained Shades together. */
export const ATTRACT_SEEDS: readonly number[] = [21, 4711];

/** How long the hero lingers on dawn before the next night starts. */
export const ATTRACT_NEXT_MS = DAWN_PANEL_DELAY_MS + 2500;

/** The golden's stand-in human: scripted, 30% random actions, its own random stream. */
export function keeperStandIn(seed: number): (sim: Sim) => number {
  const brain = new ScriptedLighter(seed + 777, 0, 30);
  return (sim) => brain.act(sim, 0);
}

/** A race night where nobody needs a keyboard. `shades` must be built for this seed. */
export function attractSession(seed: number, tallow: AgentBrain, shades: ShadeBrain): GameSession {
  const s = new GameSession(seed, "race", tallow, shades);
  s.autopilot = keeperStandIn(seed);
  return s;
}

/** The night after `seed` in the loop (the first one for an unknown seed). */
export function nextAttractSeed(seed: number): number {
  const i = ATTRACT_SEEDS.indexOf(seed);
  return ATTRACT_SEEDS[(i + 1) % ATTRACT_SEEDS.length];
}
