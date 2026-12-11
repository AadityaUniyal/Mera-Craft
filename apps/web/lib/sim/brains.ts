/**
 * Baseline brains. Mirrors training/lanternfall/brains.py.
 * - RandomBrain: uniform over the 6 actions.
 * - ScriptedBrain: map-aware greedy forager (strong baseline; with epsPct > 0 it is the Keeper proxy).
 * These are labelled "scripted"/"random" everywhere in the UI. They are not learned.
 */

import { isRival, isTarget } from "./obs";
import { ACT_INTERACT, ACT_STAY, INF, N_ACTIONS, NEIGHBOURS, Rng, SPEC, Sim, bfs, walkable } from "./sim";

export interface Brain {
  readonly name: string;
  act(sim: Sim, i: number): number;
}

export const brainSeed = (seed: number, lighterIndex: number) => seed * 31 + lighterIndex + 1;

export class RandomBrain implements Brain {
  readonly name = "random";
  private rng: Rng;
  constructor(seed: number, lighterIndex: number) {
    this.rng = new Rng(brainSeed(seed, lighterIndex));
  }
  act(): number {
    return this.rng.int(N_ACTIONS);
  }
}

export class ScriptedBrain implements Brain {
  readonly name = "scripted";
  private rng: Rng;
  constructor(seed: number, lighterIndex: number, private readonly epsPct = 0) {
    this.rng = new Rng(brainSeed(seed, lighterIndex));
  }

  act(sim: Sim, i: number): number {
    if (this.rng.int(100) < this.epsPct) return this.rng.int(N_ACTIONS);
    const me = sim.lighters[i];
    if (me.stun > 0) return ACT_STAY;
    const grid = sim.grid;

    // Flee: a Shade within Manhattan 2 and we are not standing in light.
    const lit = sim.litGrid();
    if (sim.shades.length > 0 && !lit[me.y][me.x]) {
      const safety = (x: number, y: number) => Math.min(...sim.shades.map((s) => Math.abs(s.x - x) + Math.abs(s.y - y)));
      const here = safety(me.x, me.y);
      if (here <= 2) {
        let bestA = ACT_STAY;
        let bestV = here;
        NEIGHBOURS.forEach(([dx, dy], k) => {
          const nx = me.x + dx;
          const ny = me.y + dy;
          if (walkable(grid, nx, ny)) {
            const v = safety(nx, ny);
            if (v > bestV) {
              bestA = k + 1;
              bestV = v;
            }
          }
        });
        if (bestA !== ACT_STAY) return bestA;
      }
    }

    const cartHere = sim.cartAt(me.x, me.y);
    if (cartHere !== null && cartHere.stock > 0 && me.carry < SPEC.max_carry) return ACT_INTERACT;
    const lanternHere = sim.lanternAt(me.x, me.y);
    if (lanternHere !== null && me.carry > 0 && (isTarget(lanternHere, me.team) || isRival(lanternHere, me.team))) {
      return ACT_INTERACT;
    }

    const reach = bfs([me.x, me.y], (x, y) => walkable(grid, x, y));
    const nearest = (points: [number, number][]): [[number, number] | null, number] => {
      let best: [number, number] | null = null;
      let bestD = INF;
      for (const [px, py] of points) {
        const d = reach[py][px];
        if (d < bestD) {
          best = [px, py];
          bestD = d;
        }
      }
      return [best, bestD];
    };

    const [cart, cartD] =
      me.carry < SPEC.max_carry
        ? nearest(sim.carts.filter((c) => c.stock > 0).map((c) => [c.x, c.y]))
        : [null, INF];
    const [lantern, lanternD] =
      me.carry > 0
        ? nearest(sim.lanterns.filter((l) => isTarget(l, me.team) || isRival(l, me.team)).map((l) => [l.x, l.y]))
        : [null, INF];
    let goal: [number, number];
    if (lantern !== null && (cart === null || lanternD <= cartD)) goal = lantern;
    else if (cart !== null) goal = cart;
    else return ACT_STAY;

    const dist = bfs(goal, (x, y) => walkable(grid, x, y));
    let bestD = dist[me.y][me.x];
    let bestA = ACT_STAY;
    NEIGHBOURS.forEach(([dx, dy], k) => {
      const nx = me.x + dx;
      const ny = me.y + dy;
      if (walkable(grid, nx, ny) && dist[ny][nx] < bestD) {
        bestD = dist[ny][nx];
        bestA = k + 1;
      }
    });
    return bestA;
  }
}
