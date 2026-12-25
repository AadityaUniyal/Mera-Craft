/**
 * Observation v2: TypeScript twin of training/lanternfall/v2/obs.py.
 * Layout: 18-channel (2R+1)×(2R+1) egocentric patch (channel, row, column),
 * then 20 scalars, then 3 far vectors (dx/size, dy/size, present).
 * Values are computed in double precision and stored as float32.
 */

import { isRival, isTarget } from "../sim/obs";
import type { Lantern as V1Lantern } from "../sim/sim";
import { LADDER, RAMP, SPEC, Sim, VOID, WATER, isWalkable } from "./sim";

export const R: number = SPEC.obs.radius;
export const P = 2 * R + 1;
export const N_CH = SPEC.obs.channels.length;
export const N_SCALARS = SPEC.obs.scalars.length;
export const OBS_DIM = N_CH * P * P + N_SCALARS + 3 * SPEC.obs.far_vectors.length;
export const ROLES = ["lighter", "shade", "thief", "merchant"] as const;
export type Role = (typeof ROLES)[number];

const C_OUT = 0, C_BLOCKED = 1, C_WATER = 2, C_HEIGHT = 3, C_CONN = 4, C_LOWN = 5, C_LOTHER = 6, C_LUNLIT = 7, C_CART = 8;
const C_ALLY = 9, C_RIVAL = 10, C_SHADE = 11, C_THIEF = 12, C_MERCHANT = 13, C_LIT = 14, C_SMOKE = 15, C_LURE = 16, C_PING = 17;

interface Viewer { x: number; y: number; team: number }

function viewer(sim: Sim, role: Role, idx: number): Viewer & { unit: unknown } {
  if (role === "lighter") return { ...sim.lighters[idx], team: sim.lighters[idx].team, unit: sim.lighters[idx] };
  if (role === "shade") return { x: sim.shades[idx].x, y: sim.shades[idx].y, team: -1, unit: sim.shades[idx] };
  if (role === "thief") return { x: sim.thief!.x, y: sim.thief!.y, team: -1, unit: sim.thief };
  return { x: sim.merchant!.x, y: sim.merchant!.y, team: -1, unit: sim.merchant };
}

/** Per-tick lookup tables, built once per tick and shared by every viewer. */
interface Tables {
  tick: number;
  lantern: Map<number, { light: number; owner: number }>;
  cart: Map<number, number>;
  lighters: Map<number, Map<number, number>>; // cell -> team -> count
  shades: Map<number, number>;
  lit: boolean[][];
  smoke: Set<number>;
  lure: Set<number>;
  ping: Set<number>;
}
const cache = new WeakMap<Sim, Tables>();
const k = (x: number, y: number) => y * 4096 + x;

function tables(sim: Sim): Tables {
  const c = cache.get(sim);
  if (c && c.tick === sim.tick) return c;
  const t: Tables = {
    tick: sim.tick,
    lantern: new Map(),
    cart: new Map(),
    lighters: new Map(),
    shades: new Map(),
    lit: sim.litGrid(),
    smoke: new Set(),
    lure: new Set(),
    ping: new Set(),
  };
  for (const l of sim.lanterns) t.lantern.set(k(l.x, l.y), { light: l.light, owner: l.owner });
  for (const cart of sim.carts) t.cart.set(k(cart.x, cart.y), cart.stock);
  for (const lt of sim.lighters) {
    const m = t.lighters.get(k(lt.x, lt.y)) ?? new Map<number, number>();
    m.set(lt.team, (m.get(lt.team) ?? 0) + 1);
    t.lighters.set(k(lt.x, lt.y), m);
  }
  for (const s of sim.shades) t.shades.set(k(s.x, s.y), (t.shades.get(k(s.x, s.y)) ?? 0) + 1);
  for (const s of sim.smokes) {
    for (let y = Math.max(0, s.y - 1); y < Math.min(sim.size, s.y + 2); y++) {
      for (let x = Math.max(0, s.x - 1); x < Math.min(sim.size, s.x + 2); x++) t.smoke.add(k(x, y));
    }
  }
  for (const l of sim.lures) t.lure.add(k(l.x, l.y));
  for (const p of sim.pings) t.ping.add(k(p.x, p.y));
  cache.set(sim, t);
  return t;
}

export function observe(sim: Sim, role: Role, idx = 0): Float32Array {
  const me = viewer(sim, role, idx);
  const tb = tables(sim);
  const out = new Float32Array(OBS_DIM);
  const size = sim.size;
  const maxLight = SPEC.lantern.max_light;
  const at = (ch: number, py: number, px: number) => ch * P * P + py * P + px;
  const iSmoked = tb.smoke.has(k(me.x, me.y));

  for (let py = 0; py < P; py++) {
    for (let px = 0; px < P; px++) {
      const gx = me.x - R + px;
      const gy = me.y - R + py;
      const inside = gx >= 0 && gx < size && gy >= 0 && gy < size;
      if (!inside) {
        out[at(C_OUT, py, px)] = 1;
        out[at(C_BLOCKED, py, px)] = 1;
        continue;
      }
      const c = sim.grid[gy][gx];
      const cell = k(gx, gy);
      out[at(C_OUT, py, px)] = c === VOID ? 1 : 0;
      out[at(C_BLOCKED, py, px)] = isWalkable(c) ? 0 : 1;
      out[at(C_WATER, py, px)] = c === WATER ? 1 : 0;
      out[at(C_HEIGHT, py, px)] = Math.fround(sim.height[gy][gx] / 2);
      out[at(C_CONN, py, px)] = c === LADDER ? 1 : c === RAMP ? 0.5 : 0;

      const lan = tb.lantern.get(cell);
      if (lan) {
        if (lan.light > 0 && lan.owner >= 0) {
          const v = lan.light / maxLight;
          if (role === "lighter") {
            if (lan.owner === me.team) out[at(C_LOWN, py, px)] = v;
            else out[at(C_LOTHER, py, px)] = v;
          } else {
            out[at(C_LOTHER, py, px)] = v;
          }
        } else if (lan.light === 0) {
          out[at(C_LUNLIT, py, px)] = 1;
        }
      }
      const stock = tb.cart.get(cell);
      if (stock !== undefined) out[at(C_CART, py, px)] = stock / SPEC.cart.max_stock;

      const hiddenHere = !iSmoked && tb.smoke.has(cell);
      const byTeam = tb.lighters.get(cell);
      let all = 0;
      let own = 0;
      if (byTeam) for (const [team, n] of byTeam) {
        all += n;
        if (role === "lighter" && team === me.team) own += n;
      }
      const isMe = px === R && py === R;
      if (role === "lighter") {
        const allies = own - (isMe ? 1 : 0);
        out[at(C_ALLY, py, px)] = Math.min(allies, 2) / 2;
        out[at(C_RIVAL, py, px)] = hiddenHere ? 0 : Math.min(all - own, 2) / 2;
      } else {
        out[at(C_RIVAL, py, px)] = hiddenHere ? 0 : Math.min(all, 2) / 2;
      }
      const shades = (tb.shades.get(cell) ?? 0) - (role === "shade" && isMe ? 1 : 0);
      out[at(C_SHADE, py, px)] = hiddenHere ? 0 : Math.min(shades, 2) / 2;
      const th = sim.thief;
      if (th && th.x === gx && th.y === gy && !(role === "thief" && isMe) && !hiddenHere) out[at(C_THIEF, py, px)] = 1;
      const mm = sim.merchant;
      if (mm && mm.x === gx && mm.y === gy && !(role === "merchant" && isMe)) out[at(C_MERCHANT, py, px)] = 1;
      out[at(C_LIT, py, px)] = tb.lit[gy][gx] ? 1 : 0;
      out[at(C_SMOKE, py, px)] = tb.smoke.has(cell) ? 1 : 0;
      out[at(C_LURE, py, px)] = tb.lure.has(cell) ? 1 : 0;
      out[at(C_PING, py, px)] = tb.ping.has(cell) ? 1 : 0;
    }
  }

  // scalars
  const base = N_CH * P * P;
  const T = SPEC.ticks_per_night;
  const nL = Math.max(1, sim.lanterns.length);
  const unit = me.unit as { carry?: number; stun?: number; sated?: number; tool?: number; charges?: number };
  if (role === "lighter") {
    out[base + 0] = unit.carry! / SPEC.max_carry;
    out[base + 1] = unit.stun! > 0 ? 1 : 0;
  } else if (role === "thief") {
    out[base + 0] = unit.carry! / SPEC.thief.max_carry;
    out[base + 1] = unit.stun! > 0 ? 1 : 0;
  } else if (role === "shade") {
    out[base + 1] = unit.sated! > 0 ? 1 : 0;
  }
  out[base + 2] = sim.tick / T;
  if (role === "lighter") {
    out[base + 3] = sim.teamLit(me.team) / nL;
    out[base + 4] = sim.lanterns.filter((l) => l.light > 0 && l.owner >= 0 && l.owner !== me.team).length / nL;
    if (unit.tool! > 0) out[base + 4 + unit.tool!] = 1;
    out[base + 9] = unit.charges! / 5;
  } else {
    out[base + 4] = sim.lanterns.filter((l) => l.light > 0 && l.owner >= 0).length / nL;
  }
  out[base + 10] = sim.height[me.y][me.x] / 2;
  out[base + 11 + ROLES.indexOf(role)] = 1;
  if (sim.merchant) {
    out[base + 14 + sim.merchant.offer] = 1;
    out[base + 19] = sim.merchant.price / 2;
  }

  // far vectors
  const far = base + N_SCALARS;
  const nearest = (points: [number, number][], o: number) => {
    let best: [number, number] | null = null;
    let bd = Infinity;
    for (const [px, py] of points) {
      const dd = (px - me.x) ** 2 + (py - me.y) ** 2;
      if (dd < bd) {
        best = [px, py];
        bd = dd;
      }
    }
    if (best) {
      out[o] = (best[0] - me.x) / size;
      out[o + 1] = (best[1] - me.y) / size;
      out[o + 2] = 1;
    }
  };
  if (role === "shade") {
    // Amendment 2026-12-14 (SIM_SPEC_V2 "Far vectors"): prey within sense_radius, drainable lanterns.
    const r2 = SPEC.shade.sense_radius * SPEC.shade.sense_radius;
    nearest(
      sim.lighters
        .filter((lt) => lt.carry > 0 && lt.stun === 0 && (lt.x - me.x) ** 2 + (lt.y - me.y) ** 2 <= r2)
        .map((lt) => [lt.x, lt.y]),
      far,
    );
    nearest(sim.lanterns.filter((l) => l.light > 0 && l.light <= SPEC.lantern.dim_light).map((l) => [l.x, l.y]), far + 3);
  } else {
    nearest(sim.carts.filter((c) => c.stock > 0).map((c) => [c.x, c.y]), far);
    const lans =
      role === "lighter"
        ? sim.lanterns.filter((l) => isTarget(l as V1Lantern, me.team) || isRival(l as V1Lantern, me.team))
        : sim.lanterns.filter((l) => l.light > 0);
    nearest(lans.map((l) => [l.x, l.y]), far + 3);
  }
  nearest(sim.shades.filter((_, j) => !(role === "shade" && j === idx)).map((s) => [s.x, s.y]), far + 6);
  return out;
}
