/**
 * Scripted baseline brains for every v2 role: TypeScript twin of
 * training/lanternfall/v2/brains.py. Each brain owns its own RNG.
 */

import { isRival, isTarget } from "../sim/obs";
import { INF, NEIGHBOURS, Rng } from "../sim/sim";
import {
  ACT_INTERACT,
  ACT_STAY,
  ACT_TOOL,
  type Mask,
  N_LIGHTER_ACTIONS,
  N_THIEF_ACTIONS,
  type Pt,
  SPEC,
  Sim,
  TOOL_BELL,
  TOOL_HOOK,
  TOOL_OIL,
  TOOL_SMOKE,
  bfsMulti,
  manhattan,
} from "./sim";

export const SLOT_SHADES = 100;
export const SLOT_THIEF = 200;
export const SLOT_MERCHANT = 300;
export const brainSeed = (seed: number, slot: number) => seed * 31 + slot + 1;

/** Layered BFS that stops at the first layer holding a goal (or after search_depth layers);
 * picks the lowest group, then the lowest index within it. */
export function bfsGoals(sim: Sim, start: Pt, groups: readonly (readonly Pt[])[]): { dist: Int32Array[]; goal: Pt | null } {
  const goalAt = new Map<number, [number, number]>();
  groups.forEach((pts, g) =>
    pts.forEach((p, idx) => {
      const key = p[1] * 4096 + p[0];
      if (!goalAt.has(key)) goalAt.set(key, [g, idx]);
    }),
  );
  const size = sim.size;
  const dist = Array.from({ length: size }, () => new Int32Array(size).fill(INF));
  dist[start[1]][start[0]] = 0;
  let frontier: Pt[] = [start];
  let d = 0;
  const depth = SPEC.brain.search_depth;
  while (frontier.length && d <= depth) {
    let best: [number, number] | null = null;
    for (const [x, y] of frontier) {
      const f = goalAt.get(y * 4096 + x);
      if (f && (best === null || f[0] < best[0] || (f[0] === best[0] && f[1] < best[1]))) best = f;
    }
    if (best !== null) return { dist, goal: groups[best[0]][best[1]] };
    const next: Pt[] = [];
    for (const [x, y] of frontier) {
      const m = sim.lmask[y][x];
      for (let di = 0; di < 4; di++) {
        if (!m[di]) continue;
        const nx = x + NEIGHBOURS[di][0];
        const ny = y + NEIGHBOURS[di][1];
        if (dist[ny][nx] === INF) {
          dist[ny][nx] = d + 1;
          next.push([nx, ny]);
        }
      }
    }
    frontier = next;
    d++;
  }
  return { dist, goal: null };
}

export function stepToward(sim: Sim, x: number, y: number, goal: Pt, dist: Int32Array[]): number {
  let [cx, cy] = goal;
  if (dist[cy][cx] === 0 || dist[cy][cx] === INF) return ACT_STAY;
  while (dist[cy][cx] > 1) {
    let moved = false;
    for (let d = 0; d < 4; d++) {
      const px = cx + NEIGHBOURS[d][0];
      const py = cy + NEIGHBOURS[d][1];
      if (px >= 0 && px < sim.size && py >= 0 && py < sim.size && dist[py][px] === dist[cy][cx] - 1 && sim.lmask[py][px][d ^ 1]) {
        cx = px;
        cy = py;
        moved = true;
        break;
      }
    }
    if (!moved) return ACT_STAY;
  }
  for (let d = 0; d < 4; d++) if (x + NEIGHBOURS[d][0] === cx && y + NEIGHBOURS[d][1] === cy) return d + 1;
  return ACT_STAY;
}

export function fleeMove(x: number, y: number, threats: readonly Pt[], mask: Mask): number {
  const safety = (ax: number, ay: number) => Math.min(...threats.map(([tx, ty]) => Math.abs(tx - ax) + Math.abs(ty - ay)));
  let bestA = ACT_STAY;
  let bestV = safety(x, y);
  for (let d = 0; d < 4; d++) {
    if (mask[y][x][d]) {
      const v = safety(x + NEIGHBOURS[d][0], y + NEIGHBOURS[d][1]);
      if (v > bestV) {
        bestA = d + 1;
        bestV = v;
      }
    }
  }
  return bestA;
}

export class RandomLighter {
  readonly name = "random";
  private rng: Rng;
  constructor(seed: number, i: number) {
    this.rng = new Rng(brainSeed(seed, i));
  }
  act(): number {
    return this.rng.int(N_LIGHTER_ACTIONS);
  }
}

export class ScriptedLighter {
  readonly name = "scripted";
  private rng: Rng;
  constructor(seed: number, i: number, private readonly epsPct = 0) {
    this.rng = new Rng(brainSeed(seed, i));
  }

  act(sim: Sim, i: number): number {
    if (this.rng.int(100) < this.epsPct) return this.rng.int(N_LIGHTER_ACTIONS);
    const me = sim.lighters[i];
    if (me.stun > 0) return ACT_STAY;
    const maxCarry = SPEC.max_carry;
    let shadeD = INF;
    for (const s of sim.shades) shadeD = Math.min(shadeD, manhattan(s, me));

    if ((me.tool === TOOL_BELL || me.tool === TOOL_SMOKE) && shadeD <= 3) return ACT_TOOL;
    const lit = sim.litNow();
    if (shadeD <= 2 && !lit[me.y][me.x]) {
      const a = fleeMove(me.x, me.y, sim.shades.map((s) => [s.x, s.y] as const), sim.lmask);
      if (a !== ACT_STAY) return a;
    }
    const cart = sim.cartAt(me.x, me.y);
    if (cart !== null && cart.stock > 0 && me.carry < maxCarry) return ACT_INTERACT;
    const lantern = sim.lanternAt(me.x, me.y);
    if (lantern !== null && me.carry > 0 && (isTarget(lantern, me.team) || isRival(lantern, me.team))) return ACT_INTERACT;
    const th = sim.thief;
    if (th !== null && th.stun === 0 && th.carry > 0 && manhattan(th, me) <= 1) return ACT_INTERACT;
    if (me.tool === TOOL_HOOK && me.carry > 0) {
      const l = sim.nearestLantern(me.x, me.y, SPEC.tools.hook_reach);
      if (l !== null && (isTarget(l, me.team) || isRival(l, me.team))) return ACT_TOOL;
    }
    if (me.tool === TOOL_OIL) {
      const l = sim.nearestLantern(me.x, me.y, 1);
      if (l !== null && l.owner === me.team && l.light >= 4 && l.oil === 0) return ACT_TOOL;
    }
    const m = sim.merchant;
    if (m !== null && me.tool === 0 && manhattan(m, me) <= 1 && me.carry >= m.price + 1) return ACT_INTERACT;

    const lans: Pt[] = me.carry > 0 ? sim.lanterns.filter((l) => isTarget(l, me.team) || isRival(l, me.team)).map((l) => [l.x, l.y]) : [];
    const carts: Pt[] = me.carry < maxCarry ? sim.carts.filter((c) => c.stock > 0).map((c) => [c.x, c.y]) : [];
    const { dist, goal } = bfsGoals(sim, [me.x, me.y], [lans, carts]);
    if (goal === null) return ACT_STAY;
    return stepToward(sim, me.x, me.y, goal, dist);
  }
}

export class ShadeTeam {
  readonly name = "scripted-shades";
  private rng: Rng;
  constructor(seed: number) {
    this.rng = new Rng(brainSeed(seed, SLOT_SHADES));
  }

  act(sim: Sim): number[] {
    const sh = SPEC.shade;
    const acts = new Array<number>(sim.shades.length).fill(ACT_STAY);
    if (sim.tick % sh.move_every !== 0 || sim.shades.length === 0) return acts;
    const lit = sim.litNow();
    const sources: Pt[] = sim.lighters.filter((lt) => lt.stun === 0 && !sim.smoked(lt.x, lt.y)).map((lt) => [lt.x, lt.y]);
    const field = sources.length ? bfsMulti(sim.size, sources, sim.smask, lit, sh.sense_radius) : null;
    const lure = sim.lures.length ? bfsMulti(sim.size, sim.lures.map((l) => [l.x, l.y] as const), sim.smask, lit, sh.lure_radius) : null;
    sim.shades.forEach((s, k) => {
      if (s.sated > 0) return;
      const r = this.rng.int(100);
      if (r < sh.random_move_pct) {
        acts[k] = 1 + this.rng.int(4);
        return;
      }
      const f = lure !== null && lure[s.y][s.x] <= sh.lure_radius ? lure : field;
      if (f === null) return;
      let best = f[s.y][s.x];
      for (let d = 0; d < 4; d++) {
        const nx = s.x + NEIGHBOURS[d][0];
        const ny = s.y + NEIGHBOURS[d][1];
        if (sim.smask[s.y][s.x][d] && !lit[ny][nx] && f[ny][nx] < best) {
          best = f[ny][nx];
          acts[k] = d + 1;
        }
      }
    });
    return acts;
  }
}

export class ScriptedThief {
  readonly name = "scripted-thief";
  private rng: Rng;
  constructor(seed: number, private readonly epsPct = 10) {
    this.rng = new Rng(brainSeed(seed, SLOT_THIEF));
  }

  act(sim: Sim): number {
    if (this.rng.int(100) < this.epsPct) return this.rng.int(N_THIEF_ACTIONS);
    const th = sim.thief;
    if (th === null || th.stun > 0) return ACT_STAY;
    const ts = SPEC.thief;
    const m = sim.merchant;
    if (th.carry > 0 && m !== null && manhattan(m, th) <= 1) return ACT_INTERACT;
    if (th.carry < ts.max_carry) {
      for (let i = 0; i < sim.lighters.length; i++) {
        const lt = sim.lighters[i];
        if (manhattan(lt, th) <= 1 && lt.carry > 0 && lt.stun === 0 && sim.alone(i)) return ACT_INTERACT;
      }
    }
    const close: Pt[] = sim.lighters.filter((lt) => manhattan(lt, th) <= ts.flee_radius).map((lt) => [lt.x, lt.y]);
    if (close.length) {
      const a = fleeMove(th.x, th.y, close, sim.lmask);
      if (a !== ACT_STAY) return a;
    }
    const cart = sim.cartAt(th.x, th.y);
    if (cart !== null && cart.stock > 0 && th.carry < ts.max_carry) return ACT_INTERACT;
    let goals: Pt[];
    if (th.carry >= ts.max_carry) {
      if (m === null) return ACT_STAY;
      goals = NEIGHBOURS.map(([dx, dy]) => [m.x + dx, m.y + dy] as const).filter(([x, y]) => x >= 0 && x < sim.size && y >= 0 && y < sim.size);
    } else {
      goals = sim.carts
        .filter((c) => c.stock > 0 && sim.lighters.every((lt) => Math.abs(lt.x - c.x) + Math.abs(lt.y - c.y) > ts.flee_radius))
        .map((c) => [c.x, c.y]);
    }
    const { dist, goal } = bfsGoals(sim, [th.x, th.y], [goals]);
    if (goal === null) return ACT_STAY;
    return stepToward(sim, th.x, th.y, goal, dist);
  }
}

export class ScriptedMerchant {
  readonly name = "scripted-merchant";
  private rng: Rng;
  constructor(seed: number) {
    this.rng = new Rng(brainSeed(seed, SLOT_MERCHANT));
  }

  act(sim: Sim): number {
    if (sim.merchant === null || sim.tick % SPEC.merchant.move_every !== 0) return ACT_STAY;
    if (this.rng.int(100) < 50) return ACT_STAY;
    return 1 + this.rng.int(4);
  }
}

export interface CastActions {
  lighters: number[];
  shades: number[];
  thief: number;
  merchant: number;
}

/** Scripted brains for every unit not controlled from outside. */
export class Cast {
  readonly lighters: ScriptedLighter[];
  readonly shades: ShadeTeam;
  readonly thief: ScriptedThief | null;
  readonly merchant: ScriptedMerchant | null;

  constructor(sim: Sim, seed: number, lighterEps: readonly number[] | null = null) {
    const eps = lighterEps ?? sim.lighters.map(() => 0);
    this.lighters = sim.lighters.map((_, i) => new ScriptedLighter(seed, i, eps[i]));
    this.shades = new ShadeTeam(seed);
    this.thief = sim.thief !== null ? new ScriptedThief(seed) : null;
    this.merchant = sim.merchant !== null ? new ScriptedMerchant(seed) : null;
  }

  /** overrides: lighter index -> action, for lighters controlled by a human or a policy. */
  actions(sim: Sim, overrides: ReadonlyMap<number, number> = new Map()): CastActions {
    return {
      lighters: this.lighters.map((b, i) => (overrides.has(i) ? overrides.get(i)! : b.act(sim, i))),
      shades: this.shades.act(sim),
      thief: this.thief !== null ? this.thief.act(sim) : ACT_STAY,
      merchant: this.merchant !== null ? this.merchant.act(sim) : ACT_STAY,
    };
  }
}
