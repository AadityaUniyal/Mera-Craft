/** Observation builder (docs/SIM_SPEC.md §Observation). Mirrors training/lanternfall/obs.py. */

import { GRID, SPEC, Sim, walkable, type Lantern } from "./sim";

export const OBS_DIM: number = SPEC.obs.dim;
const RANGE: number = SPEC.obs.ray_range;
const DIRS = SPEC.obs.ray_dirs as [number, number][];
const MAX_LIGHT: number = SPEC.lantern.max_light;

export function isRival(l: Lantern, team: number): boolean {
  return l.owner >= 0 && l.owner !== team && l.light > 0;
}

export function isTarget(l: Lantern, team: number): boolean {
  return !isRival(l, team) && (l.owner !== team || l.light < MAX_LIGHT);
}

export function observe(sim: Sim, i: number): Float32Array {
  const me = sim.lighters[i];
  const other = sim.lighters[1 - i];
  const team = me.team;
  const out: number[] = [];

  // 1. rays
  for (const [dx, dy] of DIRS) {
    let wall = 0,
      cart = 0,
      target = 0,
      rival = 0,
      shade = 0,
      lighter = 0;
    for (let k = 1; k <= RANGE; k++) {
      const x = me.x + dx * k;
      const y = me.y + dy * k;
      if (!walkable(sim.grid, x, y)) {
        wall = k;
        break;
      }
      if (cart === 0 && sim.carts.some((c) => c.x === x && c.y === y && c.stock > 0)) cart = k;
      if (target === 0 && sim.lanterns.some((l) => l.x === x && l.y === y && isTarget(l, team))) target = k;
      if (rival === 0 && sim.lanterns.some((l) => l.x === x && l.y === y && isRival(l, team))) rival = k;
      if (shade === 0 && sim.shades.some((s) => s.x === x && s.y === y)) shade = k;
      if (lighter === 0 && other.x === x && other.y === y) lighter = k;
    }
    for (const v of [wall, cart, target, rival, shade, lighter]) out.push(v ? v / RANGE : 1.0);
  }

  // 2. scalars
  const n = Math.max(1, sim.lanterns.length);
  const ownLit = sim.lanterns.filter((l) => l.light > 0 && l.owner === team).length;
  const rivalLit = sim.lanterns.filter((l) => isRival(l, team)).length;
  out.push(
    me.carry / SPEC.max_carry,
    me.stun > 0 ? 1.0 : 0.0,
    sim.tick / SPEC.ticks_per_night,
    ownLit / n,
    rivalLit / n,
    sim.coop ? 1.0 : 0.0,
    other.carry / SPEC.max_carry,
  );

  // 3. nearest vectors
  const groups: [number, number][][] = [
    sim.carts.filter((c) => c.stock > 0).map((c) => [c.x, c.y]),
    sim.lanterns.filter((l) => isTarget(l, team) || isRival(l, team)).map((l) => [l.x, l.y]),
    sim.shades.map((s) => [s.x, s.y]),
  ];
  for (const pts of groups) {
    let best: [number, number] | null = null;
    let bestD = Infinity;
    for (const [px, py] of pts) {
      const d = (px - me.x) ** 2 + (py - me.y) ** 2;
      if (d < bestD) {
        best = [px, py];
        bestD = d;
      }
    }
    if (best === null) out.push(0, 0, 0);
    else out.push((best[0] - me.x) / GRID, (best[1] - me.y) / GRID, 1.0);
  }

  if (out.length !== OBS_DIM) throw new Error(`observation has ${out.length} values, expected ${OBS_DIM}`);
  return Float32Array.from(out);
}
