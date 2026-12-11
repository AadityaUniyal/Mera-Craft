/**
 * Lanternfall simulation v2: TypeScript twin of training/lanternfall/v2/sim.py.
 * Rules: docs/SIM_SPEC_V2.md. Keep the structure identical to the Python file so
 * the two can be diffed side by side. Golden files in shared/golden/v2 prove parity.
 */

import spec from "./env_spec.json";
import { INF, NEIGHBOURS, Rng, fnv1a } from "../sim/sim";

export const SPEC = spec;
export const D: number = spec.district_size;
export const FLOOR = spec.cells.FLOOR;
export const BLOCK = spec.cells.BLOCK;
export const WATER = spec.cells.WATER;
export const BRIDGE = spec.cells.BRIDGE;
export const VOID = spec.cells.VOID;
export const RAMP = spec.cells.RAMP;
export const LADDER = spec.cells.LADDER;
export const STREET: number = spec.levels.street;
export const ROOF: number = spec.levels.roof;
export const TYPES: string[] = spec.district_types;
type DistrictParams = (typeof spec.district_params)["hub"];
const PARAMS = spec.district_params as Record<string, DistrictParams>;

export const ACT_STAY = 0;
export const ACT_N = 1;
export const ACT_W = 4;
export const ACT_INTERACT = 5;
export const ACT_TOOL = 6;
export const ACT_PING = 7;
export const TOOL_NONE = 0;
export const TOOL_HOOK = 1;
export const TOOL_BELL = 2;
export const TOOL_SMOKE = 3;
export const TOOL_OIL = 4;
export const N_LIGHTER_ACTIONS = spec.lighter_actions.length;
export const N_SHADE_ACTIONS = spec.shade_actions.length;
export const N_THIEF_ACTIONS = spec.thief_actions.length;
export const MAX_LIGHTERS = spec.mapgen.lighter_spawns.length;

export function isWalkable(c: number): boolean {
  return c === FLOOR || c === BRIDGE || c === RAMP || c === LADDER;
}

// ---- entities -----------------------------------------------------------------
export interface Lantern { x: number; y: number; owner: number; light: number; oil: number }
export interface Cart { x: number; y: number; stock: number }
export interface Lighter { x: number; y: number; team: number; carry: number; stun: number; score: number; tool: number; charges: number }
export interface Shade { x: number; y: number; sated: number }
export interface Thief { x: number; y: number; carry: number; stun: number; score: number }
export interface Merchant { x: number; y: number; hx: number; hy: number; offer: number; price: number; sales: number }
export interface Timed { x: number; y: number; ttl: number; owner: number }
export type Pt = readonly [number, number];
/** Allowed moves per cell, in NEIGHBOURS order (N, S, E, W). */
export type Mask = boolean[][][];

export interface World {
  size: number;
  districts: number;
  types: string[];
  grid: number[][];
  height: number[][];
  lanterns: Lantern[];
  carts: Cart[];
  lighterSpawns: Pt[];
  shadeSpawns: Pt[];
  thiefSpawn: Pt;
  merchantSpawn: Pt;
}

export type SimEvent =
  | { type: "pickup" | "deposit" | "douse" | "ping"; lighter: number }
  | { type: "caught"; lighter: number; lost: number }
  | { type: "stolen"; lighter: number }
  | { type: "scare"; lighter: number; recovered: number }
  | { type: "buy"; lighter: number; tool: number; price: number }
  | { type: "tool"; lighter: number; tool: number }
  | { type: "cart_stolen" }
  | { type: "sell"; n: number }
  | { type: "drain"; shade: number; lantern: number };

export interface Rewards { lighters: number[]; shades: number; thief: number; merchant: number }
export interface StepResult { rewards: Rewards; done: boolean; events: SimEvent[] }

// ---- movement rules ----------------------------------------------------------
export function canStep(grid: number[][], height: number[][], ax: number, ay: number, bx: number, by: number, shade: boolean): boolean {
  const c = grid[by][bx];
  if (!isWalkable(c) || (shade && c === LADDER)) return false;
  if (height[ay][ax] === height[by][bx]) return true;
  const a = grid[ay][ax];
  if (shade) return a === RAMP || c === RAMP;
  return a === RAMP || a === LADDER || c === RAMP || c === LADDER;
}

export function moveMasks(grid: number[][], height: number[][], size: number, shade: boolean): Mask {
  const out: Mask = [];
  for (let y = 0; y < size; y++) {
    const row: boolean[][] = [];
    for (let x = 0; x < size; x++) {
      const m: boolean[] = [];
      for (const [dx, dy] of NEIGHBOURS) {
        const nx = x + dx;
        const ny = y + dy;
        m.push(nx >= 0 && nx < size && ny >= 0 && ny < size && isWalkable(grid[y][x]) && canStep(grid, height, x, y, nx, ny, shade));
      }
      row.push(m);
    }
    out.push(row);
  }
  return out;
}

export function bfsMulti(size: number, starts: readonly Pt[], mask: Mask, blocked: boolean[][] | null = null, maxDepth = INF): Int32Array[] {
  const dist = Array.from({ length: size }, () => new Int32Array(size).fill(INF));
  const qx: number[] = [];
  const qy: number[] = [];
  for (const [sx, sy] of starts) {
    if (dist[sy][sx] === INF) {
      dist[sy][sx] = 0;
      qx.push(sx);
      qy.push(sy);
    }
  }
  for (let h = 0; h < qx.length; h++) {
    const x = qx[h];
    const y = qy[h];
    const nd = dist[y][x] + 1;
    if (nd > maxDepth) continue;
    const m = mask[y][x];
    for (let d = 0; d < 4; d++) {
      if (!m[d]) continue;
      const nx = x + NEIGHBOURS[d][0];
      const ny = y + NEIGHBOURS[d][1];
      if (dist[ny][nx] !== INF || (blocked !== null && blocked[ny][nx])) continue;
      dist[ny][nx] = nd;
      qx.push(nx);
      qy.push(ny);
    }
  }
  return dist;
}

// ---- world generation --------------------------------------------------------
export function chooseTypes(rng: Rng, n: number): string[] {
  if (n === 1) return [TYPES[rng.int(TYPES.length)]];
  const pool = TYPES.filter((t) => t !== "hub");
  for (let i = pool.length - 1; i > 0; i--) {
    const j = rng.int(i + 1);
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  if (n === 2) return pool.slice(0, 4);
  return [...pool.slice(0, 4), "hub", ...pool.slice(4, 8)];
}

const key = (x: number, y: number) => y * 4096 + x;

export function generateWorld(seed: number, districts = 1, layout: readonly string[] | null = null): World {
  if (![1, 2, 3].includes(districts)) throw new Error("districts must be 1, 2 or 3");
  const mg = spec.mapgen;
  const rng = new Rng(seed);
  const n = districts;
  const size = D * n;
  const types = layout !== null ? [...layout] : chooseTypes(rng, n);
  if (types.length !== n * n || !types.every((t) => TYPES.includes(t))) throw new Error("bad layout");

  const grid = Array.from({ length: size }, () => new Array<number>(size).fill(FLOOR));
  const height = Array.from({ length: size }, () => new Array<number>(size).fill(STREET));
  for (let i = 0; i < size; i++) {
    for (const [x, y] of [[i, 0], [i, size - 1], [0, i], [size - 1, i]]) {
      grid[y][x] = VOID;
      height[y][x] = 0;
    }
  }

  const sd = types.includes("hub") ? types.indexOf("hub") : 0;
  const sox = (sd % n) * D;
  const soy = Math.floor(sd / n) * D;
  const lighterSpawns: Pt[] = mg.lighter_spawns.map(([x, y]) => [sox + x, soy + y] as const);
  const shadeSpawns: Pt[] = [];
  for (const [sx, sy] of mg.shade_spawns) {
    for (let k = 0; k < n * n; k++) shadeSpawns.push([(k % n) * D + sx, Math.floor(k / n) * D + sy]);
  }
  const reserved = [...lighterSpawns, ...shadeSpawns];
  const clear = mg.spawn_clearance;
  const nearSpawn = (x: number, y: number) => reserved.some(([px, py]) => Math.max(Math.abs(x - px), Math.abs(y - py)) <= clear);

  let lanterns: Lantern[] = [];
  let carts: Cart[] = [];
  const lanternCells = new Set<number>();
  const cartCells = new Set<number>();

  for (let k = 0; k < n * n; k++) {
    const p = PARAMS[types[k]];
    const ox = (k % n) * D;
    const oy = Math.floor(k / n) * D;
    const setc = (lx: number, ly: number, c: number) => {
      grid[oy + ly][ox + lx] = c;
      if (c === WATER) height[oy + ly][ox + lx] = 0;
    };
    const setBridge = (lx: number, ly: number) => {
      grid[oy + ly][ox + lx] = BRIDGE;
      height[oy + ly][ox + lx] = STREET;
    };

    // 1. canal
    if (p.canal) {
      const cy = mg.canal_row_min + rng.int(mg.canal_row_span);
      for (let lx = 1; lx < D - 1; lx++) setc(lx, cy, WATER);
      const nb = 1 + rng.int(p.max_bridges);
      for (let b = 0; b < nb; b++) setBridge(2 + rng.int(D - 4), cy);
    }
    // 2. pool
    if (p.pool) {
      for (let ly = 7; ly < 17; ly++) {
        for (let lx = 7; lx < 17; lx++) {
          if (!(lx >= 9 && lx <= 14 && ly >= 9 && ly <= 14)) setc(lx, ly, WATER);
        }
      }
      for (const [lx, ly] of [[11, 11], [12, 11], [11, 12], [12, 12]]) setc(lx, ly, BLOCK);
      for (const [lx, ly] of [[11, 7], [11, 8], [12, 15], [12, 16], [7, 12], [8, 12], [15, 11], [16, 11]]) setBridge(lx, ly);
    }
    // 3. tower
    if (p.tower) for (const [lx, ly] of mg.tower) setc(lx, ly, BLOCK);
    // 4. roofs and connectors
    let placed = 0;
    for (let attempt = 0; attempt < mg.roof_attempts; attempt++) {
      if (placed >= p.roofs) break;
      const w = mg.roof_w_min + rng.int(mg.roof_w_span);
      const h = mg.roof_h_min + rng.int(mg.roof_h_span);
      const rx = 1 + rng.int(D - w - 1);
      const ry = 1 + rng.int(D - h - 1);
      const cells: Pt[] = [];
      for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) cells.push([ox + rx + i, oy + ry + j]);
      if (!cells.every(([x, y]) => grid[y][x] === FLOOR && height[y][x] === STREET && !nearSpawn(x, y))) continue;
      for (const [x, y] of cells) height[y][x] = ROOF;
      placed++;
      const border: Pt[] = [];
      for (let i = 0; i < w; i++) border.push([rx + i, ry - 1]);
      for (let i = 0; i < w; i++) border.push([rx + i, ry + h]);
      for (let j = 0; j < h; j++) border.push([rx - 1, ry + j]);
      for (let j = 0; j < h; j++) border.push([rx + w, ry + j]);
      const cands: [number, number][] = [];
      for (const [lx, ly] of border) {
        if (lx >= 1 && lx <= D - 2 && ly >= 1 && ly <= D - 2) {
          const gx = ox + lx;
          const gy = oy + ly;
          if (grid[gy][gx] === FLOOR && height[gy][gx] === STREET && !nearSpawn(gx, gy)) cands.push([gx, gy]);
        }
      }
      for (const [kind, count] of [[RAMP, mg.roof_connectors.ramps], [LADDER, mg.roof_connectors.ladders]] as const) {
        for (let c = 0; c < count; c++) {
          if (cands.length) {
            const [gx, gy] = cands.splice(rng.int(cands.length), 1)[0];
            grid[gy][gx] = kind;
          }
        }
      }
    }
    // 5. stalls
    let here = 0;
    for (let attempt = 0; attempt < p.stall_attempts; attempt++) {
      const x = ox + 1 + rng.int(D - 3);
      const y = oy + 1 + rng.int(D - 2);
      if (here >= p.max_lanterns) continue;
      if (y + 1 >= size) continue;
      const trio: Pt[] = [[x, y], [x + 1, y], [x, y + 1]];
      if (!trio.every(([cx, cy]) => grid[cy][cx] === FLOOR)) continue;
      if (new Set(trio.map(([cx, cy]) => height[cy][cx])).size !== 1) continue;
      if (trio.some(([cx, cy]) => lanternCells.has(key(cx, cy)) || nearSpawn(cx, cy))) continue;
      grid[y][x] = BLOCK;
      grid[y][x + 1] = BLOCK;
      lanterns.push({ x, y: y + 1, owner: -1, light: 0, oil: 0 });
      lanternCells.add(key(x, y + 1));
      here++;
    }
    // 6. carts
    placed = 0;
    for (let attempt = 0; attempt < mg.cart_attempts; attempt++) {
      if (placed >= p.carts) break;
      const x = ox + 1 + rng.int(D - 2);
      const y = oy + 1 + rng.int(D - 2);
      if (grid[y][x] !== FLOOR || height[y][x] !== STREET) continue;
      if (lanternCells.has(key(x, y)) || cartCells.has(key(x, y)) || nearSpawn(x, y)) continue;
      carts.push({ x, y, stock: spec.cart.max_stock });
      cartCells.add(key(x, y));
      placed++;
    }
  }

  const resolve = (district: number, pref: readonly number[]): Pt => {
    const ox = (district % n) * D;
    const oy = Math.floor(district / n) * D;
    const start: Pt = [ox + pref[0], oy + pref[1]];
    const seen = new Set<number>([key(start[0], start[1])]);
    const q: Pt[] = [start];
    for (let h = 0; h < q.length; h++) {
      const [x, y] = q[h];
      if (grid[y][x] === FLOOR && height[y][x] === STREET && !lanternCells.has(key(x, y)) && !cartCells.has(key(x, y))) return [x, y];
      for (const [dx, dy] of NEIGHBOURS) {
        const nx = x + dx;
        const ny = y + dy;
        if (nx >= 0 && nx < size && ny >= 0 && ny < size && !seen.has(key(nx, ny))) {
          seen.add(key(nx, ny));
          q.push([nx, ny]);
        }
      }
    }
    throw new Error("no free cell");
  };
  const thiefD = types.includes("alley") ? types.indexOf("alley") : n * n - 1;
  const merchantD = types.includes("wharf") ? types.indexOf("wharf") : sd;
  const thiefSpawn = resolve(thiefD, mg.thief_spawn);
  const merchantSpawn = resolve(merchantD, mg.merchant_spawn);

  // 7. reachability
  const reach = bfsMulti(size, [lighterSpawns[0]], moveMasks(grid, height, size, false));
  lanterns = lanterns.filter((l) => reach[l.y][l.x] < INF);
  carts = carts.filter((c) => reach[c.y][c.x] < INF);
  return { size, districts: n, types, grid, height, lanterns, carts, lighterSpawns, shadeSpawns, thiefSpawn, merchantSpawn };
}

export function worldHash(w: World): number {
  const vals: number[] = [w.size];
  for (const row of w.grid) vals.push(...row);
  for (const row of w.height) vals.push(...row);
  for (const l of w.lanterns) vals.push(l.x, l.y);
  for (const c of w.carts) vals.push(c.x, c.y);
  vals.push(w.thiefSpawn[0], w.thiefSpawn[1], w.merchantSpawn[0], w.merchantSpawn[1]);
  return fnv1a(vals);
}

export const manhattan = (a: { x: number; y: number }, b: { x: number; y: number }) => Math.abs(a.x - b.x) + Math.abs(a.y - b.y);

export interface SimOptions {
  districts?: number;
  teams?: readonly number[];
  thief?: boolean;
  merchant?: boolean;
  layout?: readonly string[] | null;
}

// ---- the simulation ----------------------------------------------------------
export class Sim {
  readonly seed: number;
  readonly world: World;
  readonly size: number;
  readonly districts: number;
  readonly grid: number[][];
  readonly height: number[][];
  lanterns: Lantern[];
  carts: Cart[];
  readonly lmask: Mask;
  readonly smask: Mask;
  lighters: Lighter[];
  shades: Shade[] = [];
  thief: Thief | null;
  merchant: Merchant | null;
  lures: Timed[] = [];
  smokes: Timed[] = [];
  pings: Timed[] = [];
  rng: Rng;
  tick = 0;
  done = false;
  private litCache: { tick: number; lit: boolean[][] } | null = null;

  constructor(seed: number, opts: SimOptions = {}) {
    const districts = opts.districts ?? 1;
    const teams = opts.teams ?? [0, 1];
    if (teams.length < 1 || teams.length > MAX_LIGHTERS) throw new Error("bad lighter count");
    this.seed = seed;
    const w = generateWorld(seed, districts, opts.layout ?? null);
    this.world = w;
    this.size = w.size;
    this.districts = districts;
    this.grid = w.grid;
    this.height = w.height;
    this.lanterns = w.lanterns;
    this.carts = w.carts;
    this.lmask = moveMasks(w.grid, w.height, w.size, false);
    this.smask = moveMasks(w.grid, w.height, w.size, true);
    this.lighters = teams.map((team, i) => ({ x: w.lighterSpawns[i][0], y: w.lighterSpawns[i][1], team, carry: 0, stun: 0, score: 0, tool: 0, charges: 0 }));
    this.thief = (opts.thief ?? true) ? { x: w.thiefSpawn[0], y: w.thiefSpawn[1], carry: 0, stun: 0, score: 0 } : null;
    const [mx, my] = w.merchantSpawn;
    this.merchant = (opts.merchant ?? true) ? { x: mx, y: my, hx: mx, hy: my, offer: 0, price: 0, sales: 0 } : null;
    this.rng = new Rng(seed * 7919 + 1);
    if (this.merchant) this.newOffer();
  }

  // ---- helpers -------------------------------------------------------
  lanternAt(x: number, y: number): Lantern | null {
    for (const l of this.lanterns) if (l.x === x && l.y === y) return l;
    return null;
  }

  cartAt(x: number, y: number): Cart | null {
    for (const c of this.carts) if (c.x === x && c.y === y) return c;
    return null;
  }

  litGrid(): boolean[][] {
    const ls = spec.lantern;
    const size = this.size;
    const lit = Array.from({ length: size }, () => new Array<boolean>(size).fill(false));
    for (const l of this.lanterns) {
      if (l.light <= 0) continue;
      const r = l.light > ls.dim_light ? ls.lit_radius : 0;
      for (let y = Math.max(0, l.y - r); y < Math.min(size, l.y + r + 1); y++) {
        for (let x = Math.max(0, l.x - r); x < Math.min(size, l.x + r + 1); x++) lit[y][x] = true;
      }
    }
    return lit;
  }

  /** litGrid() for the current tick, cached; valid between steps (brains use this). */
  litNow(): boolean[][] {
    if (this.litCache === null || this.litCache.tick !== this.tick) this.litCache = { tick: this.tick, lit: this.litGrid() };
    return this.litCache.lit;
  }

  smoked(x: number, y: number): boolean {
    return this.smokes.some((s) => Math.max(Math.abs(s.x - x), Math.abs(s.y - y)) <= 1);
  }

  teamLit(team: number): number {
    return this.lanterns.filter((l) => l.light > 0 && l.owner === team).length;
  }

  teams(): number[] {
    return Array.from(new Set(this.lighters.map((l) => l.team))).sort((a, b) => a - b);
  }

  alone(i: number): boolean {
    const me = this.lighters[i];
    const r = spec.thief.alone_radius;
    return !this.lighters.some((o, j) => j !== i && manhattan(o, me) <= r);
  }

  private newOffer(): void {
    const m = this.merchant!;
    m.offer = 1 + this.rng.int(4);
    m.price = spec.tools.price[m.offer];
  }

  private feed(i: number, lantern: Lantern, ev: SimEvent[]): void {
    const ls = spec.lantern;
    const lt = this.lighters[i];
    lt.carry -= 1;
    if (lantern.owner >= 0 && lantern.owner !== lt.team && lantern.light > 0) {
      lantern.light = Math.max(0, lantern.light - ls.light_per_ember);
      if (lantern.light === 0) lantern.owner = -1;
      lt.score += spec.scoring.douse;
      ev.push({ type: "douse", lighter: i });
    } else {
      lantern.owner = lt.team;
      lantern.light = Math.min(ls.max_light, lantern.light + ls.light_per_ember);
      lt.score += spec.scoring.deposit;
      ev.push({ type: "deposit", lighter: i });
    }
  }

  nearestLantern(x: number, y: number, reach: number): Lantern | null {
    let best: Lantern | null = null;
    let bestD = reach + 1;
    for (const l of this.lanterns) {
      const d = Math.abs(l.x - x) + Math.abs(l.y - y);
      if (d < bestD) {
        best = l;
        bestD = d;
      }
    }
    return best;
  }

  // ---- step ----------------------------------------------------------
  step(lighterActions: readonly number[], shadeActions: readonly number[] = [], thiefAction = 0, merchantAction = 0): StepResult {
    if (this.done) throw new Error("night is over; create a new Sim");
    const ls = spec.lantern;
    const tools = spec.tools;
    const t = this.tick;
    const ev: SimEvent[] = [];
    const maxCarry = spec.max_carry;

    // 1. lighters
    this.lighters.forEach((lt, i) => {
      if (lt.stun > 0) {
        lt.stun -= 1;
        return;
      }
      const a = lighterActions[i];
      if (a >= ACT_N && a <= ACT_W) {
        if (this.lmask[lt.y][lt.x][a - 1]) {
          lt.x += NEIGHBOURS[a - 1][0];
          lt.y += NEIGHBOURS[a - 1][1];
        }
      } else if (a === ACT_INTERACT) {
        const cart = this.cartAt(lt.x, lt.y);
        const lantern = this.lanternAt(lt.x, lt.y);
        const th = this.thief;
        const m = this.merchant;
        if (cart !== null && cart.stock > 0 && lt.carry < maxCarry) {
          lt.carry += 1;
          cart.stock -= 1;
          ev.push({ type: "pickup", lighter: i });
        } else if (lantern !== null && lt.carry > 0) {
          this.feed(i, lantern, ev);
        } else if (th !== null && th.stun === 0 && manhattan(th, lt) <= 1) {
          const give = Math.min(th.carry, maxCarry - lt.carry);
          lt.carry += give;
          th.carry = 0;
          th.stun = spec.thief.stun_ticks;
          ev.push({ type: "scare", lighter: i, recovered: give });
        } else if (m !== null && manhattan(m, lt) <= 1 && lt.tool === TOOL_NONE && lt.carry >= m.price) {
          lt.carry -= m.price;
          lt.tool = m.offer;
          lt.charges = tools.charges[m.offer];
          m.sales += m.price;
          ev.push({ type: "buy", lighter: i, tool: m.offer, price: m.price });
        }
      } else if (a === ACT_TOOL && lt.tool !== TOOL_NONE) {
        let used = false;
        if (lt.tool === TOOL_HOOK) {
          const target = this.nearestLantern(lt.x, lt.y, tools.hook_reach);
          if (target !== null && lt.carry > 0) {
            this.feed(i, target, ev);
            used = true;
          }
        } else if (lt.tool === TOOL_BELL) {
          this.lures.push({ x: lt.x, y: lt.y, ttl: tools.bell_ticks, owner: -1 });
          used = true;
        } else if (lt.tool === TOOL_SMOKE) {
          this.smokes.push({ x: lt.x, y: lt.y, ttl: tools.smoke_ticks, owner: -1 });
          used = true;
        } else if (lt.tool === TOOL_OIL) {
          const target = this.nearestLantern(lt.x, lt.y, 1);
          if (target !== null) {
            target.oil = tools.oil_ticks;
            used = true;
          }
        }
        if (used) {
          ev.push({ type: "tool", lighter: i, tool: lt.tool });
          lt.charges -= 1;
          if (lt.charges === 0) lt.tool = TOOL_NONE;
        }
      } else if (a === ACT_PING) {
        this.pings = this.pings.filter((p) => p.owner !== i);
        this.pings.push({ x: lt.x, y: lt.y, ttl: tools.ping_ticks, owner: i });
        ev.push({ type: "ping", lighter: i });
      }
    });

    // 2. thief
    const th = this.thief;
    if (th !== null) {
      const ts = spec.thief;
      const a = thiefAction;
      if (th.stun > 0) {
        th.stun -= 1;
      } else if (a >= ACT_N && a <= ACT_W) {
        if (t % ts.move_every === 0 && this.lmask[th.y][th.x][a - 1]) {
          th.x += NEIGHBOURS[a - 1][0];
          th.y += NEIGHBOURS[a - 1][1];
        }
      } else if (a === ACT_INTERACT) {
        const cart = this.cartAt(th.x, th.y);
        const m = this.merchant;
        if (cart !== null && cart.stock > 0 && th.carry < ts.max_carry) {
          cart.stock -= 1;
          th.carry += 1;
          ev.push({ type: "cart_stolen" });
        } else if (m !== null && th.carry > 0 && manhattan(m, th) <= 1) {
          th.score += th.carry;
          m.sales += th.carry;
          ev.push({ type: "sell", n: th.carry });
          th.carry = 0;
        } else if (th.carry < ts.max_carry) {
          for (let i = 0; i < this.lighters.length; i++) {
            const lt = this.lighters[i];
            if (manhattan(lt, th) <= 1 && lt.carry > 0 && lt.stun === 0 && this.alone(i)) {
              lt.carry -= 1;
              th.carry += 1;
              ev.push({ type: "stolen", lighter: i });
              break;
            }
          }
        }
      }
    }

    // 3. merchant
    const m = this.merchant;
    if (m !== null && t % spec.merchant.move_every === 0 && merchantAction >= ACT_N && merchantAction <= ACT_W) {
      if (this.lmask[m.y][m.x][merchantAction - 1]) {
        const nx = m.x + NEIGHBOURS[merchantAction - 1][0];
        const ny = m.y + NEIGHBOURS[merchantAction - 1][1];
        if (Math.max(Math.abs(nx - m.hx), Math.abs(ny - m.hy)) <= spec.merchant.home_radius) {
          m.x = nx;
          m.y = ny;
        }
      }
    }

    // 4. shades
    const sh = spec.shade;
    const lit = this.litGrid();
    this.shades.forEach((s, k) => {
      if (s.sated > 0) {
        s.sated -= 1;
        return;
      }
      if (t % sh.move_every !== 0) return;
      const a = k < shadeActions.length ? shadeActions[k] : ACT_STAY;
      if (a >= ACT_N && a <= ACT_W && this.smask[s.y][s.x][a - 1]) {
        const [dx, dy] = NEIGHBOURS[a - 1];
        if (!lit[s.y + dy][s.x + dx]) {
          s.x += dx;
          s.y += dy;
        }
      }
      for (let li = 0; li < this.lanterns.length; li++) {
        const l = this.lanterns[li];
        if (l.light > 0 && l.light <= ls.dim_light && Math.abs(l.x - s.x) + Math.abs(l.y - s.y) <= 1) {
          l.light -= 1;
          if (l.light === 0) l.owner = -1;
          s.sated = sh.sated_ticks;
          ev.push({ type: "drain", shade: k, lantern: li });
          break;
        }
      }
    });

    // 5. contacts
    for (const s of this.shades) {
      if (s.sated > 0) continue;
      for (let i = 0; i < this.lighters.length; i++) {
        const lt = this.lighters[i];
        if (lt.x === s.x && lt.y === s.y && lt.stun === 0) {
          ev.push({ type: "caught", lighter: i, lost: lt.carry });
          lt.carry = 0;
          lt.stun = spec.stun_ticks;
          s.sated = sh.sated_ticks;
          break;
        }
      }
    }

    // 6. decay, 7. refill
    if ((t + 1) % ls.decay_every === 0) {
      for (const l of this.lanterns) {
        if (l.oil > 0 || l.light === 0) continue;
        l.light -= 1;
        if (l.light === 0) l.owner = -1;
      }
    }
    if ((t + 1) % spec.cart.refill_every === 0) {
      for (const c of this.carts) c.stock = Math.min(spec.cart.max_stock, c.stock + 1);
    }

    // 8. timers
    for (const l of this.lanterns) if (l.oil > 0) l.oil -= 1;
    for (const lst of [this.lures, this.smokes, this.pings]) for (const item of lst) item.ttl -= 1;
    this.lures = this.lures.filter((x) => x.ttl > 0);
    this.smokes = this.smokes.filter((x) => x.ttl > 0);
    this.pings = this.pings.filter((x) => x.ttl > 0);

    // 9. merchant offer rotation
    if (m !== null && (t + 1) % spec.merchant.offer_every === 0) this.newOffer();

    // 10. spawn
    let base = 0;
    for (const [atTick, count] of sh.schedule) if (atTick <= t + 1) base = count;
    const target = base * this.districts;
    const spawns = this.world.shadeSpawns;
    while (this.shades.length < target) {
      const [px, py] = spawns[this.shades.length % spawns.length];
      this.shades.push({ x: px, y: py, sated: 0 });
    }

    // 11. advance
    this.tick = t + 1;
    this.done = this.tick >= spec.ticks_per_night;
    return { rewards: this.rewards(ev), done: this.done, events: ev };
  }

  private rewards(ev: SimEvent[]): Rewards {
    const rw = spec.reward;
    const lr = rw.lighter;
    const team = new Map<number, number>(this.teams().map((tm) => [tm, 0]));
    const add = (i: number, v: number) => {
      const tm = this.lighters[i].team;
      team.set(tm, team.get(tm)! + v);
    };
    let shades = 0;
    let thief = 0;
    let merchant = 0;
    for (const e of ev) {
      switch (e.type) {
        case "pickup": add(e.lighter, lr.pickup); break;
        case "deposit": add(e.lighter, lr.deposit); break;
        case "douse": add(e.lighter, lr.douse); break;
        case "caught":
          add(e.lighter, lr.ember_lost * e.lost);
          shades += rw.shade.ember_lost * e.lost;
          break;
        case "stolen":
          add(e.lighter, lr.ember_stolen);
          thief += rw.thief.steal;
          break;
        case "scare":
          add(e.lighter, lr.scare);
          thief += rw.thief.scared;
          break;
        case "cart_stolen": thief += rw.thief.steal; break;
        case "sell":
          thief += rw.thief.sell * e.n;
          merchant += rw.merchant.sale * e.n;
          break;
        case "buy": merchant += rw.merchant.sale * e.price; break;
        case "drain": shades += rw.shade.drain; break;
        default: break;
      }
    }
    if (this.done) for (const tm of team.keys()) team.set(tm, team.get(tm)! + lr.dawn_bonus_per_lantern * this.teamLit(tm));
    return { lighters: this.lighters.map((lt) => team.get(lt.team)!), shades, thief, merchant };
  }

  // ---- scores and hashing ---------------------------------------------
  teamScore(team: number): number {
    let s = 0;
    for (const lt of this.lighters) if (lt.team === team) s += lt.score;
    if (this.done) s += spec.scoring.dawn_bonus_per_lantern * this.teamLit(team);
    return s;
  }

  stateHash(): number {
    const vals: number[] = [this.tick];
    for (const lt of this.lighters) vals.push(lt.x, lt.y, lt.carry, lt.stun, lt.score, lt.tool, lt.charges);
    for (const l of this.lanterns) vals.push(l.owner + 1, l.light, l.oil);
    for (const c of this.carts) vals.push(c.stock);
    vals.push(this.shades.length);
    for (const s of this.shades) vals.push(s.x, s.y, s.sated);
    if (this.thief !== null) {
      const th = this.thief;
      vals.push(th.x, th.y, th.carry, th.stun, th.score);
    }
    if (this.merchant !== null) {
      const mm = this.merchant;
      vals.push(mm.x, mm.y, mm.offer, mm.price, mm.sales);
    }
    for (const lst of [this.lures, this.smokes, this.pings]) {
      vals.push(lst.length);
      for (const item of lst) vals.push(item.x, item.y, item.ttl, item.owner + 1);
    }
    return fnv1a(vals);
  }
}
