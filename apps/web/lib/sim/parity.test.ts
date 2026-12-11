/**
 * Python <-> TypeScript parity (GAME_PLAN.md §5.1).
 * Golden files are produced by training/scripts/make_golden.py from the Python reference sim.
 * Every map, state hash, brain action, observation and score must be reproduced here.
 */

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { RandomBrain, ScriptedBrain, type Brain } from "./brains";
import { OBS_DIM, observe } from "./obs";
import { SPEC, Sim, generateMap, mapHash } from "./sim";

const GOLDEN = resolve(__dirname, "../../../../shared/golden");
const load = (name: string) => JSON.parse(readFileSync(resolve(GOLDEN, name), "utf-8"));

const mapsGolden = load("maps.json") as { spec_version: string; maps: Record<string, number> };
const rolloutsGolden = load("rollouts.json") as {
  spec_version: string;
  obs_every: number;
  runs: {
    seed: number;
    coop: boolean;
    keeper_eps: number;
    agent_brain: "scripted" | "random";
    actions: [number, number][];
    hashes: number[];
    obs_samples: { tick: number; obs: number[][] }[];
    team_scores: [number, number];
    reward_sums: [number, number];
  }[];
};

const OBS_TOL = 1e-6;

describe("spec", () => {
  it("goldens were generated from the same spec version", () => {
    expect(mapsGolden.spec_version).toBe(SPEC.version);
    expect(rolloutsGolden.spec_version).toBe(SPEC.version);
  });
});

describe("map generation parity", () => {
  it(`reproduces ${Object.keys(mapsGolden.maps).length} Python map hashes`, () => {
    const mismatches: string[] = [];
    for (const [seed, hash] of Object.entries(mapsGolden.maps)) {
      if (mapHash(generateMap(Number(seed))) !== hash) mismatches.push(seed);
    }
    expect(mismatches).toEqual([]);
  });
});

describe("closed-loop rollout parity", () => {
  for (const run of rolloutsGolden.runs) {
    const label = `seed ${run.seed} ${run.coop ? "co-op" : "race"} (agent: ${run.agent_brain})`;
    it(label, () => {
      const sim = new Sim(run.seed, run.coop);
      const keeper: Brain = new ScriptedBrain(run.seed, 0, run.keeper_eps);
      const agent: Brain = run.agent_brain === "scripted" ? new ScriptedBrain(run.seed, 1) : new RandomBrain(run.seed, 1);
      const samples = new Map(run.obs_samples.map((s) => [s.tick, s.obs]));
      const rewardSums = [0, 0];

      const checkObs = () => {
        const expected = samples.get(sim.tick);
        if (!expected) return;
        for (let i = 0; i < 2; i++) {
          const got = observe(sim, i);
          expect(got.length).toBe(OBS_DIM);
          for (let k = 0; k < OBS_DIM; k++) {
            const diff = Math.abs(got[k] - expected[i][k]);
            if (diff > OBS_TOL) {
              throw new Error(`obs mismatch at tick ${sim.tick}, lighter ${i}, index ${k}: ${got[k]} vs ${expected[i][k]}`);
            }
          }
        }
      };

      run.actions.forEach((recorded, t) => {
        checkObs();
        // The TS brains must choose exactly what the Python brains chose (same RNG streams).
        const chosen = [keeper.act(sim, 0), agent.act(sim, 1)];
        if (chosen[0] !== recorded[0] || chosen[1] !== recorded[1]) {
          throw new Error(`action mismatch at tick ${t}: TS ${chosen} vs Python ${recorded}`);
        }
        const res = sim.step(recorded);
        rewardSums[0] += res.rewards[0];
        rewardSums[1] += res.rewards[1];
        if (sim.stateHash() !== run.hashes[t]) {
          throw new Error(`state hash mismatch after tick ${t}`);
        }
      });
      checkObs();

      expect(sim.done).toBe(true);
      expect([sim.teamScore(0), sim.teamScore(sim.lighters[1].team)]).toEqual(run.team_scores);
      expect(rewardSums[0]).toBeCloseTo(run.reward_sums[0], 5);
      expect(rewardSums[1]).toBeCloseTo(run.reward_sums[1], 5);
    });
  }
});
