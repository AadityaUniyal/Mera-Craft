/**
 * Lanternfall simulation: TypeScript twin of training/lanternfall/sim.py.
 * Rules: docs/SIM_SPEC.md. Constants: ./env_spec.json.
 * Keep the structure identical to the Python file so the two can be diffed side by side.
 * CI replays Python-recorded golden rollouts through this code (lib/sim/parity.test.ts).
 */

import SPEC from "./env_spec.json";

export { SPEC };
export const GRID: number = SPEC.grid;
export const FLOOR = SPEC.cells.FLOOR;
export const BLOCK = SPEC.cells.BLOCK;
export const WATER = SPEC.cells.WATER;
export const BRIDGE = SPEC.cells.BRIDGE;
export const VOID = SPEC.cells.VOID;
export const NEIGHBOURS: ReadonlyArray<readonly [number, number]> = [
  [0, -1],
  [0, 1],
  [1, 0],
  [-1, 0],
]; // N, S, E, W
export const ACT_STAY = 0;
export const ACT_N = 1;
export const ACT_W = 4;
export const ACT_INTERACT = 5;
export const N_ACTIONS: number = SPEC.actions.length;
export const INF = 1_000_000_000;

/** Park–Miller minimal standard generator. 16807 * (2^31 - 1) < 2^53, so it is integer-exact in JS. */
export class Rng {
  static readonly M = 2147483647;
  s: number;
  constructor(seed: number) {
    let s = seed % Rng.M;
    if (s <= 0) s += Rng.M - 1;
    this.s = s;
  }
  next(): number {
    this.s = (this.s * 16807) % Rng.M;
    return this.s;
  }
  int(n: number): number {
    return this.next() % n;
  }
}

export function fnv1a(values: number[]): number {
  let h = 2166136261;
  for (const v of values) {
    h = Math.imul((h ^ v) >>> 0, 16777619) >>> 0;
  }
  return h;
}

export interface Lantern {
  x: number;
  y: number;
  owner: number;
  light: number;
}
export interface Cart {
  x: number;
  y: number;
  stock: number;
}
export interface Lighter {
  x: number;
  y: number;
  team: number;
  carry: number;
  stun: number;
  score: number;
}
export interface Shade {
  x: number;
  y: number;
  sated: number;
}
export interface MapData {
  grid: number[][];
  lanterns: Lantern[];
  carts: Cart[];
}
export interface SimEvent {
  type: "pickup" | "deposit" | "douse" | "caught";
  lighter: number;
  lost?: number;
}
export interface StepResult {
  rewards: number[];
  done: boolean;
  events: SimEvent[];
}

export function walkable(grid: number[][], x: number, y: number): boolean {
  return x >= 0 && x < GRID && y >= 0 && y < GRID && (grid[y][x] === FLOOR || grid[y][x] === BRIDGE);
}

/** Distances from start; only cells where passable(x, y) holds are expanded into. */
export function bfs(start: readonly [number, number], passable: (x: number, y: number) => boolean): Int32Array[] {
  const dist = Array.from({ length: GRID }, () => new Int32Array(GRID).fill(INF));
  const [sx, sy] = start;
  dist[sy][sx] = 0;
  const qx = new Int32Array(GRID * GRID);
  const qy = new Int32Array(GRID * GRID);
  let head = 0;
  let tail = 0;
  qx[tail] = sx;
  qy[tail++] = sy;
  while (head < tail) {
    const x = qx[head];
    const y = qy[head++];
    const d = dist[y][x] + 1;
    for (const [dx, dy] of NEIGHBOURS) {
      const nx = x + dx;
      const ny = y + dy;
      if (nx >= 0 && nx < GRID && ny >= 0 && ny < GRID && dist[ny][nx] === INF && passable(nx, ny)) {
        dist[ny][nx] = d;
        qx[tail] = nx;
        qy[tail++] = ny;
      }
    }
  }
  return dist;
}

export function generateMap(seed: number): MapData {
  const mg = SPEC.mapgen;
  const rng = new Rng(seed);
  const grid = Array.from({ length: GRID }, () => new Array<number>(GRID).fill(FLOOR));
  for (let i = 0; i < GRID; i++) {
    grid[0][i] = grid[GRID - 1][i] = grid[i][0] = grid[i][GRID - 1] = VOID;
  }

  const cy = mg.canal_row_min + rng.int(mg.canal_row_span);
  for (let x = 1; x < GRID - 1; x++) grid[cy][x] = WATER;
  const nb = 1 + rng.int(mg.max_bridges);
  for (let b = 0; b < nb; b++) {
    const bx = 2 + rng.int(20);
    grid[cy][bx] = BRIDGE;
  }

  for (const [tx, ty] of mg.tower) grid[ty][tx] = BLOCK;

  const spawns: number[][] = [mg.spawn_keeper, mg.spawn_agent, ...SPEC.shade.spawns];
  const clear = mg.spawn_clearance;
  const nearSpawn = (x: number, y: number) =>
    spawns.some(([sx, sy]) => Math.max(Math.abs(x - sx), Math.abs(y - sy)) <= clear);
  const key = (x: number, y: number) => y * GRID + x;

  const lanterns: Lantern[] = [];
  const lanternCells = new Set<number>();
  for (let a = 0; a < mg.stall_attempts; a++) {
    const x = 1 + rng.int(21);
    const y = 1 + rng.int(22);
    const cells: [number, number][] = [
      [x, y],
      [x + 1, y],
      [x, y + 1],
    ];
    if (lanterns.length >= mg.max_lanterns) continue;
    if (!cells.every(([cx, cy2]) => cx >= 0 && cx < GRID && cy2 >= 0 && cy2 < GRID)) continue;
    if (!cells.every(([cx, cy2]) => grid[cy2][cx] === FLOOR)) continue;
    if (cells.some(([cx, cy2]) => lanternCells.has(key(cx, cy2))) || cells.some(([cx, cy2]) => nearSpawn(cx, cy2))) continue;
    grid[y][x] = BLOCK;
    grid[y][x + 1] = BLOCK;
    lanterns.push({ x, y: y + 1, owner: -1, light: 0 });
    lanternCells.add(key(x, y + 1));
  }

  const carts: Cart[] = [];
  const cartCells = new Set<number>();
  for (let a = 0; a < mg.cart_attempts; a++) {
    if (carts.length >= SPEC.cart.count) break;
    const x = 1 + rng.int(22);
    const y = 1 + rng.int(22);
    if (grid[y][x] !== FLOOR || lanternCells.has(key(x, y)) || cartCells.has(key(x, y)) || nearSpawn(x, y)) continue;
    carts.push({ x, y, stock: SPEC.cart.max_stock });
    cartCells.add(key(x, y));
  }

  const reach = bfs([mg.spawn_keeper[0], mg.spawn_keeper[1]], (x, y) => walkable(grid, x, y));
  return {
    grid,
    lanterns: lanterns.filter((l) => reach[l.y][l.x] < INF),
    carts: carts.filter((c) => reach[c.y][c.x] < INF),
  };
}

export function mapHash(m: MapData): number {
  const vals: number[] = [];
  for (const row of m.grid) vals.push(...row);
  for (const l of m.lanterns) vals.push(l.x, l.y);
  for (const c of m.carts) vals.push(c.x, c.y);
  return fnv1a(vals);
}

export class Sim {
  readonly seed: number;
  readonly coop: boolean;
  grid: number[][];
  lanterns: Lantern[];
  carts: Cart[];
  lighters: Lighter[];
  shades: Shade[] = [];
  rng: Rng;
  tick = 0;
  done = false;

  constructor(seed: number, coop = false) {
    this.seed = seed;
    this.coop = coop;
    const m = generateMap(seed);
    this.grid = m.grid;
    this.lanterns = m.lanterns;
    this.carts = m.carts;
    const [kx, ky] = SPEC.mapgen.spawn_keeper;
    const [ax, ay] = SPEC.mapgen.spawn_agent;
    this.lighters = [
      { x: kx, y: ky, team: 0, carry: 0, stun: 0, score: 0 },
      { x: ax, y: ay, team: coop ? 0 : 1, carry: 0, stun: 0, score: 0 },
    ];
    // Gameplay RNG is separate from the map-generation RNG (SIM_SPEC: Random numbers).
    this.rng = new Rng(seed * 7919 + 1);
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
    const r = SPEC.lantern.lit_radius;
    const lit = Array.from({ length: GRID }, () => new Array<boolean>(GRID).fill(false));
    for (const l of this.lanterns) {
      if (l.light > 0) {
        for (let y = Math.max(0, l.y - r); y < Math.min(GRID, l.y + r + 1); y++) {
          for (let x = Math.max(0, l.x - r); x < Math.min(GRID, l.x + r + 1); x++) lit[y][x] = true;
        }
      }
    }
    return lit;
  }

  teamLit(team: number): number {
    return this.lanterns.filter((l) => l.light > 0 && l.owner === team).length;
  }

  teams(): number[] {
    return Array.from(new Set(this.lighters.map((l) => l.team))).sort((a, b) => a - b);
  }

  // ---- step ----------------------------------------------------------
  step(actions: number[]): StepResult {
    if (this.done) throw new Error("night is over; create a new Sim");
    const ls = SPEC.lantern;
    const rw = SPEC.reward;
    const t = this.tick;
    const eventReward = this.lighters.map(() => 0);
    const events: SimEvent[] = [];

    // 1. lighters
    this.lighters.forEach((lt, i) => {
      if (lt.stun > 0) {
        lt.stun -= 1;
        return;
      }
      const a = actions[i];
      if (a >= ACT_N && a <= ACT_W) {
        const [dx, dy] = NEIGHBOURS[a - 1];
        if (walkable(this.grid, lt.x + dx, lt.y + dy)) {
          lt.x += dx;
          lt.y += dy;
        }
      } else if (a === ACT_INTERACT) {
        const cart = this.cartAt(lt.x, lt.y);
        const lantern = this.lanternAt(lt.x, lt.y);
        if (cart !== null && cart.stock > 0 && lt.carry < SPEC.max_carry) {
          lt.carry += 1;
          cart.stock -= 1;
          eventReward[i] += rw.pickup;
          events.push({ type: "pickup", lighter: i });
        } else if (lantern !== null && lt.carry > 0) {
          lt.carry -= 1;
          if (lantern.owner >= 0 && lantern.owner !== lt.team && lantern.light > 0) {
            lantern.light = Math.max(0, lantern.light - ls.light_per_ember);
            if (lantern.light === 0) lantern.owner = -1;
            lt.score += SPEC.scoring.douse;
            eventReward[i] += rw.douse;
            events.push({ type: "douse", lighter: i });
          } else {
            lantern.owner = lt.team;
            lantern.light = Math.min(ls.max_light, lantern.light + ls.light_per_ember);
            lt.score += SPEC.scoring.deposit;
            eventReward[i] += rw.deposit;
            events.push({ type: "deposit", lighter: i });
          }
        }
      }
    });

    // 2. shades
    const sh = SPEC.shade;
    const lit = this.litGrid(); // lanterns cannot change during the shade phase
    const shadeWalkable = (x: number, y: number) => walkable(this.grid, x, y) && !lit[y][x];
    for (const s of this.shades) {
      if (s.sated > 0) {
        s.sated -= 1;
        continue;
      }
      if (t % sh.move_every !== 0) continue;
      const reach = bfs([s.x, s.y], shadeWalkable);
      let target: Lighter | null = null;
      let best = INF;
      for (const lt of this.lighters) {
        const d = reach[lt.y][lt.x];
        if (d < best) {
          best = d;
          target = lt;
        }
      }
      const r = this.rng.int(100);
      if (r < sh.random_move_pct) {
        const [dx, dy] = NEIGHBOURS[this.rng.int(4)];
        if (shadeWalkable(s.x + dx, s.y + dy)) {
          s.x += dx;
          s.y += dy;
        }
      } else if (target !== null) {
        const dist = bfs([target.x, target.y], shadeWalkable);
        let bestD = dist[s.y][s.x];
        let move: [number, number] | null = null;
        for (const [dx, dy] of NEIGHBOURS) {
          const nx = s.x + dx;
          const ny = s.y + dy;
          if (shadeWalkable(nx, ny) && dist[ny][nx] < bestD) {
            bestD = dist[ny][nx];
            move = [nx, ny];
          }
        }
        if (move !== null) {
          s.x = move[0];
          s.y = move[1];
        }
      }
    }

    // 3. contacts
    for (const s of this.shades) {
      for (let i = 0; i < this.lighters.length; i++) {
        const lt = this.lighters[i];
        if (lt.x === s.x && lt.y === s.y && lt.stun === 0) {
          eventReward[i] += rw.ember_lost * lt.carry;
          events.push({ type: "caught", lighter: i, lost: lt.carry });
          lt.carry = 0;
          lt.stun = SPEC.stun_ticks;
          s.sated = sh.sated_ticks;
          break;
        }
      }
    }

    // 4. decay, 5. refill
    if ((t + 1) % ls.decay_every === 0) {
      for (const l of this.lanterns) {
        l.light = Math.max(0, l.light - 1);
        if (l.light === 0) l.owner = -1;
      }
    }
    if ((t + 1) % SPEC.cart.refill_every === 0) {
      for (const c of this.carts) c.stock = Math.min(SPEC.cart.max_stock, c.stock + 1);
    }

    // 6. spawn
    let targetCount = 0;
    for (const [atTick, count] of sh.schedule) if (atTick <= t + 1) targetCount = count;
    while (this.shades.length < targetCount) {
      const [px, py] = sh.spawns[this.shades.length % sh.spawns.length];
      this.shades.push({ x: px, y: py, sated: 0 });
    }

    // 7. advance and team rewards
    this.tick = t + 1;
    this.done = this.tick >= SPEC.ticks_per_night;
    const teamReward = new Map<number, number>(this.teams().map((tm) => [tm, 0]));
    this.lighters.forEach((lt, i) => teamReward.set(lt.team, (teamReward.get(lt.team) ?? 0) + eventReward[i]));
    if (this.done) {
      for (const tm of Array.from(teamReward.keys())) {
        teamReward.set(tm, (teamReward.get(tm) ?? 0) + rw.dawn_bonus_per_lantern * this.teamLit(tm));
      }
    }
    return { rewards: this.lighters.map((lt) => teamReward.get(lt.team) ?? 0), done: this.done, events };
  }

  // ---- scores and hashing ---------------------------------------------
  teamScore(team: number): number {
    let s = this.lighters.filter((lt) => lt.team === team).reduce((acc, lt) => acc + lt.score, 0);
    if (this.done) s += SPEC.scoring.dawn_bonus_per_lantern * this.teamLit(team);
    return s;
  }

  stateHash(): number {
    const vals: number[] = [this.tick];
    for (const lt of this.lighters) vals.push(lt.x, lt.y, lt.carry, lt.stun, lt.score);
    for (const l of this.lanterns) vals.push(l.owner + 1, l.light);
    for (const c of this.carts) vals.push(c.stock);
    vals.push(this.shades.length);
    for (const s of this.shades) vals.push(s.x, s.y, s.sated);
    return fnv1a(vals);
  }
}
