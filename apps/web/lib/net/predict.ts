/**
 * Local prediction for this screen's own Keeper (Phase 7.3).
 *
 * In lockstep a key press reaches the sim `delay` ticks later (more for a guest). Waiting for it
 * makes the Keeper feel sluggish, so the screen draws its own Keeper where its own inputs will take
 * it. That is exact for movement: a lighter moves by its action alone (sim.step: stun, then the
 * move mask), before anything else in the tick. The one thing the screen cannot know ahead is a
 * Shade catching the Keeper on the way; then the confirmed state disagrees and the drawn Keeper
 * glides back (reconciliation). Nothing here changes the sim: only the picture leads.
 */

import { NEIGHBOURS } from "../sim/sim";
import { ACT_N, ACT_W, type Sim } from "../sim2/sim";
import type { Pos } from "../game/session";

/**
 * Lighter `slot`'s cell after each of `inputs` in turn, from the sim's current state: element 0 is
 * now, element k is after k ticks. Only the lighter's own stun and the move mask are used.
 */
export function predictPath(sim: Sim, slot: number, inputs: readonly number[]): Pos[] {
  const lt = sim.lighters[slot];
  let { x, y, stun } = lt;
  const out: Pos[] = [{ x, y }];
  for (const a of inputs) {
    if (stun > 0) stun -= 1;
    else if (a >= ACT_N && a <= ACT_W && sim.lmask[y][x][a - 1]) {
      x += NEIGHBOURS[a - 1][0];
      y += NEIGHBOURS[a - 1][1];
    }
    out.push({ x, y });
  }
  return out;
}

/** Move `from` towards `to` by at most `maxStep` cells (straight line). */
export function chase(from: Pos, to: Pos, maxStep: number): Pos {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const d = Math.hypot(dx, dy);
  if (d <= maxStep || d === 0) return { x: to.x, y: to.y };
  return { x: from.x + (dx / d) * maxStep, y: from.y + (dy / d) * maxStep };
}
