/**
 * Sim v2 Python <-> TypeScript parity. Golden files come from
 * training/scripts/make_golden_v2.py (the Python reference). The TypeScript twin
 * must reproduce every world, every unit's scripted action, every per-tick state
 * hash, the sampled observations, the final scores and the reward sums.
 */

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { Cast } from "./brains";
import { OBS_DIM, observe, type Role } from "./obs";
import { SPEC, Sim, generateWorld, worldHash } from "./sim";

const GOLDEN = resolve(__dirname, "../../../../shared/golden/v2");
const load = (name: string) => JSON.parse(readFileSync(resolve(GOLDEN, name), "utf-8"));

interface WorldRow { seed: number; districts: number; layout?: string[]; types: string[]; hash: number }
interface Rollout {
  seed: number;
  districts: number;
  teams: number[];
  eps: number[];
  thief?: boolean;
  merchant?: boolean;
  layout?: string[];
  world_hash: number;
  actions: string[];
  hashes: number[];
  obs: { tick: number; role: Role; idx: number; values: [number, number][] }[];
  team_scores: Record<string, number>;
  thief_score: number;
  merchant_sales: number;
  reward_sums: { lighters: number[]; shades: number; thief: number; merchant: number };
}

const worlds = load("worlds.json") as { spec: string; worlds: WorldRow[] };
const rollouts = load("rollouts.json") as { spec: string; rollouts: Rollout[] };
const TOL = 1e-6;

describe("sim v2 spec", () => {
  it("goldens match this spec version", () => {
    expect(worlds.spec).toBe(SPEC.version);
    expect(rollouts.spec).toBe(SPEC.version);
  });
});

describe("sim v2 worlds", () => {
  it(`reproduces ${worlds.worlds.length} world hashes and district layouts`, () => {
    const bad: string[] = [];
    for (const w of worlds.worlds) {
      const g = generateWorld(w.seed, w.districts, w.layout ?? null);
      if (worldHash(g) !== w.hash || g.types.join() !== w.types.join()) bad.push(`${w.seed}/${w.districts}/${w.layout ?? ""}`);
    }
    expect(bad).toEqual([]);
  });
});

describe("sim v2 rollouts", () => {
  for (const r of rollouts.rollouts) {
    const label = `seed ${r.seed}, ${r.districts}x${r.districts}, teams ${r.teams.join("")}${r.layout ? `, ${r.layout[0]}` : ""}`;
    it(label, () => {
      const sim = new Sim(r.seed, {
        districts: r.districts,
        teams: r.teams,
        thief: r.thief ?? true,
        merchant: r.merchant ?? true,
        layout: r.layout ?? null,
      });
      expect(worldHash(sim.world)).toBe(r.world_hash);
      const cast = new Cast(sim, r.seed, r.eps);
      const sums = { lighters: r.teams.map(() => 0), shades: 0, thief: 0, merchant: 0 };
      const obsByTick = new Map<number, Rollout["obs"]>();
      for (const o of r.obs) obsByTick.set(o.tick, [...(obsByTick.get(o.tick) ?? []), o]);

      while (!sim.done) {
        const t = sim.tick;
        for (const o of obsByTick.get(t) ?? []) {
          const got = observe(sim, o.role, o.idx);
          expect(got.length).toBe(OBS_DIM);
          const want = new Float32Array(OBS_DIM);
          for (const [i, v] of o.values) want[i] = v;
          let worst = 0;
          let at = -1;
          for (let i = 0; i < OBS_DIM; i++) {
            const d = Math.abs(got[i] - want[i]);
            if (d > worst) {
              worst = d;
              at = i;
            }
          }
          expect(worst, `obs ${o.role}${o.idx} at tick ${t}, index ${at}`).toBeLessThanOrEqual(TOL);
        }
        const a = cast.actions(sim);
        const enc = `${a.lighters.join("")}|${a.shades.join("")}|${a.thief}${a.merchant}`;
        expect(enc, `actions at tick ${t}`).toBe(r.actions[t]);
        const res = sim.step(a.lighters, a.shades, a.thief, a.merchant);
        res.rewards.lighters.forEach((v, i) => (sums.lighters[i] += v));
        sums.shades += res.rewards.shades;
        sums.thief += res.rewards.thief;
        sums.merchant += res.rewards.merchant;
        expect(sim.stateHash(), `state hash after tick ${t}`).toBe(r.hashes[t]);
      }
      for (const [team, score] of Object.entries(r.team_scores)) expect(sim.teamScore(Number(team))).toBe(score);
      expect(sim.thief?.score ?? 0).toBe(r.thief_score);
      expect(sim.merchant?.sales ?? 0).toBe(r.merchant_sales);
      sums.lighters.forEach((v, i) => expect(v).toBeCloseTo(r.reward_sums.lighters[i], 5));
      expect(sums.shades).toBeCloseTo(r.reward_sums.shades, 5);
      expect(sums.thief).toBeCloseTo(r.reward_sums.thief, 5);
      expect(sums.merchant).toBeCloseTo(r.reward_sums.merchant, 5);
    });
  }
});
