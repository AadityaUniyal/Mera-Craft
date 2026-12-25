import { describe, expect, it } from "vitest";
import stats from "../../public/models/kit/canal_walk.stats.json";
import { BLOCK, BRIDGE, FLOOR, VOID, WATER } from "../sim2/sim";
import { KIT_PIECES, countByPiece, kitLayout } from "./kitLayout";
import { newPlaySim } from "./play";

const SEEDS = [1, 7, 21, 42, 99, 1234];

describe("Canal Walk kit layout", () => {
  it("stats file lists every piece the layout uses, one draw call each", () => {
    for (const p of KIT_PIECES) {
      expect(stats.pieces[p].draw_calls).toBe(1);
      expect(stats.pieces[p].triangles).toBeGreaterThan(0);
    }
    expect(stats.bytes).toBeLessThan(stats.budgets.assets_mb_compressed * 1e6);
  });

  it.each(SEEDS)("seed %i: every piece sits on the cell type it was made for", (seed) => {
    const sim = newPlaySim(seed, "race");
    const ps = kitLayout(sim);
    const at = (x: number, y: number) => sim.grid[y]?.[x] ?? VOID;
    for (const p of ps) {
      const c = at(p.x, p.y);
      if (p.piece === "floor_a" || p.piece === "floor_b") expect(c).toBe(FLOOR);
      if (p.piece === "bridge") expect(c).toBe(BRIDGE);
      if (p.piece === "piling") expect(c).toBe(VOID);
      if (p.piece === "crate" || p.piece === "barrel") expect(c).toBe(BLOCK);
      if (p.piece === "stall") {
        expect(c).toBe(BLOCK);
        expect(at(p.x + 1, p.y)).toBe(BLOCK);
        expect(sim.lanterns.some((l) => l.x === p.x && l.y === p.y + 1)).toBe(true);
      }
      if (p.piece === "canal_lip") {
        // rot 0 faces south (+y); the lip must face a water cell
        const dx = Math.round(Math.sin(p.rot));
        const dy = Math.round(Math.cos(p.rot));
        expect(at(p.x + dx, p.y + dy)).toBe(WATER);
      }
    }
    // every walkable floor is dressed exactly once, every lantern and cart has its piece
    const n = countByPiece(ps);
    let floors = 0;
    for (const row of sim.grid) for (const c of row) if (c === FLOOR) floors++;
    expect(n.floor_a + n.floor_b).toBe(floors);
    expect(n.lantern_post).toBe(sim.lanterns.length);
    expect(n.cart).toBe(sim.carts.length);
    // no BLOCK cell is both part of a stall and dressed as a crate or barrel
    const cells = new Set<string>();
    for (const p of ps.filter((q) => q.piece === "stall")) cells.add(`${p.x},${p.y}`).add(`${p.x + 1},${p.y}`);
    for (const p of ps.filter((q) => q.piece === "crate" || q.piece === "barrel")) expect(cells.has(`${p.x},${p.y}`)).toBe(false);
  });

  it("is deterministic and inside the scene budget", () => {
    for (const seed of SEEDS) {
      const ps = kitLayout(newPlaySim(seed, "coop"));
      expect(kitLayout(newPlaySim(seed, "coop"))).toEqual(ps);
      const n = countByPiece(ps);
      const tris = KIT_PIECES.reduce((s, p) => s + n[p] * stats.pieces[p].triangles, 0);
      expect(tris).toBeLessThan(stats.budgets.triangles_on_screen);
    }
  });
});
