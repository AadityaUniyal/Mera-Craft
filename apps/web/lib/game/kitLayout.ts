/**
 * Where each piece of the Canal Walk kit (art/blender/build_canal_kit.py) goes on a sim v2 board.
 * Pure: it reads only the world (grid, height, lanterns, carts), so tests can count triangles and
 * draw calls for real layouts without a browser.
 *
 * Rules (kit pieces are authored on a 1 m grid, origin at the cell centre, street level at y = 0):
 * - every walkable street or roof FLOOR cell gets a floor tile (two variants, picked by a cell hash);
 * - a FLOOR cell next to WATER gets a canal lip on each water side;
 * - BRIDGE cells get a bridge, turned to cross the water;
 * - a stall is the sim's pair of BLOCK cells (x, y), (x+1, y) with its lantern at (x, y+1);
 *   any other BLOCK cell gets a crate or a barrel;
 * - every lantern gets a post (its bulb stays dynamic: colour and brightness change each tick);
 * - every cart gets a cart body (its embers stay dynamic);
 * - VOID cells get pilings on about one cell in three, so the edge of the world reads as old
 *   harbour water rather than a wall.
 * RAMP and LADDER cells keep their grey-box shapes until a district with roofs is dressed.
 */

import { BLOCK, BRIDGE, FLOOR, ROOF, VOID, WATER, type World } from "../sim2/sim";

export const KIT_PIECES = [
  "floor_a",
  "floor_b",
  "canal_lip",
  "bridge",
  "stall",
  "lantern_post",
  "lantern_bulb",
  "cart",
  "piling",
  "barrel",
  "crate",
] as const;
export type KitPiece = (typeof KIT_PIECES)[number];

export interface Placement {
  piece: KitPiece;
  /** Cell coordinates (sim x, sim y). */
  x: number;
  y: number;
  /** Rotation about the vertical axis, radians (0 = as authored). */
  rot: number;
  /** Height level of the cell: 1 street, 2 roof. */
  level: number;
}

/** A small deterministic hash so variants don't change between frames or reloads. */
export function cellHash(x: number, y: number): number {
  let h = Math.imul(x + 0x9e37, 0x85ebca6b) ^ Math.imul(y + 0x7f4a, 0xc2b2ae35);
  h ^= h >>> 15;
  h = Math.imul(h, 0x2c1b3c6d);
  h ^= h >>> 12;
  return h >>> 0;
}

// Direction to a neighbour -> rotation that turns the piece's south (+z) side toward it.
const SIDES: readonly [number, number, number][] = [
  [0, 1, 0], // south
  [0, -1, Math.PI], // north
  [1, 0, Math.PI / 2], // east
  [-1, 0, -Math.PI / 2], // west
];

export function kitLayout(w: Pick<World, "size" | "grid" | "height" | "lanterns" | "carts">): Placement[] {
  const { size, grid, height } = w;
  const at = (x: number, y: number) => (x >= 0 && y >= 0 && x < size && y < size ? grid[y][x] : VOID);
  const out: Placement[] = [];
  const stallCells = new Set<string>();

  for (const l of w.lanterns) {
    const sy = l.y - 1;
    if (at(l.x, sy) === BLOCK && at(l.x + 1, sy) === BLOCK && !stallCells.has(`${l.x},${sy}`) && !stallCells.has(`${l.x + 1},${sy}`)) {
      stallCells.add(`${l.x},${sy}`);
      stallCells.add(`${l.x + 1},${sy}`);
      out.push({ piece: "stall", x: l.x, y: sy, rot: 0, level: height[sy][l.x] });
    }
    out.push({ piece: "lantern_post", x: l.x, y: l.y, rot: 0, level: height[l.y][l.x] });
  }
  for (const c of w.carts) out.push({ piece: "cart", x: c.x, y: c.y, rot: (cellHash(c.x, c.y) % 4) * (Math.PI / 2), level: height[c.y][c.x] });

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const c = grid[y][x];
      const h = cellHash(x, y);
      if (c === FLOOR) {
        out.push({ piece: h % 3 === 0 ? "floor_b" : "floor_a", x, y, rot: (h >>> 4) % 4 * (Math.PI / 2), level: height[y][x] });
        if (height[y][x] < ROOF) {
          for (const [dx, dy, rot] of SIDES) if (at(x + dx, y + dy) === WATER) out.push({ piece: "canal_lip", x, y, rot, level: 1 });
        }
      } else if (c === BRIDGE) {
        const waterEW = at(x - 1, y) === WATER || at(x + 1, y) === WATER;
        const waterNS = at(x, y - 1) === WATER || at(x, y + 1) === WATER;
        // planks run east-west by default (crossing a canal that runs east-west)
        out.push({ piece: "bridge", x, y, rot: waterEW && !waterNS ? Math.PI / 2 : 0, level: 1 });
      } else if (c === BLOCK && !stallCells.has(`${x},${y}`)) {
        out.push({ piece: h % 2 ? "crate" : "barrel", x, y, rot: (h >>> 3) % 4 * (Math.PI / 2), level: height[y][x] });
      } else if (c === VOID && h % 3 === 0) {
        out.push({ piece: "piling", x, y, rot: (h >>> 5) % 4 * (Math.PI / 2), level: 1 });
      }
    }
  }
  return out;
}

/** Instances per piece, for allocating one InstancedMesh per piece and material. */
export function countByPiece(ps: readonly Placement[]): Record<KitPiece, number> {
  const n = Object.fromEntries(KIT_PIECES.map((p) => [p, 0])) as Record<KitPiece, number>;
  for (const p of ps) n[p.piece]++;
  return n;
}
