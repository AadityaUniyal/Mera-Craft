/**
 * The home hero's attract nights against the Python reference: the stand-in Keeper, the trained
 * Tallow and the trained Shades, driven only through GameSession.update as the page drives it,
 * must reproduce every tick's state hash in shared/golden/v2/play_shades.json.
 */

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { loadPolicy } from "../policy/net";
import { MANIFEST_BRAINS, netBrain, netShadeBrain } from "./agents";
import { ATTRACT_NEXT_MS, ATTRACT_SEEDS, attractSession, nextAttractSeed } from "./attract";
import { DAWN_PANEL_DELAY_MS } from "./feel";
import { TICK_MS } from "./session";

const MODELS = resolve(__dirname, "../../public/models");
const load = (character: string) => {
  const entry = MANIFEST_BRAINS.find((b) => b.character === character)!;
  return { entry, net: loadPolicy(JSON.parse(readFileSync(resolve(MODELS, entry.file), "utf-8"))) };
};
const tallow = load("tallow");
const shades = load("shades");

interface Night {
  seed: number;
  mode: string;
  human: string;
  agent: string;
  hashes: number[];
  human_score: number;
  agent_score: number;
}
const golden = JSON.parse(readFileSync(resolve(__dirname, "../../../../shared/golden/v2/play_shades.json"), "utf-8")) as {
  nights: Night[];
};

describe("attract mode", () => {
  for (const seed of ATTRACT_SEEDS) {
    it(`seed ${seed}: the live night matches Python on every tick`, () => {
      const n = golden.nights.find((g) => g.seed === seed && g.mode === "race");
      expect(n, "every attract seed needs a race golden").toBeDefined();
      const s = attractSession(
        seed,
        netBrain(tallow.entry, tallow.net, "Tallow"),
        netShadeBrain(shades.entry, shades.net, seed, "Shades"),
      );
      const hashes: number[] = [];
      let frames = 0;
      // Uneven frame times, as a browser gives; hitstops only delay ticks.
      while (!s.done && frames < 20000) {
        const before = s.sim.tick;
        s.update(frames % 3 === 0 ? 33 : 16.7);
        frames++;
        if (s.sim.tick !== before) hashes.push(s.sim.stateHash());
        if (s.sim.tick - before > 1) throw new Error("frame steps of 33 ms should never run two ticks");
      }
      expect(s.done).toBe(true);
      expect(s.humanActions.join("")).toBe(n!.human);
      expect(s.agentActions.join("")).toBe(n!.agent);
      expect(hashes).toEqual(n!.hashes);
      expect([s.humanScore(), s.agentScore()]).toEqual([n!.human_score, n!.agent_score]);
    });
  }

  it("loops through the seeds and waits for the dawn move first", () => {
    expect(nextAttractSeed(ATTRACT_SEEDS[0])).toBe(ATTRACT_SEEDS[1]);
    expect(nextAttractSeed(ATTRACT_SEEDS[ATTRACT_SEEDS.length - 1])).toBe(ATTRACT_SEEDS[0]);
    expect(nextAttractSeed(-1)).toBe(ATTRACT_SEEDS[0]);
    expect(ATTRACT_NEXT_MS).toBeGreaterThan(DAWN_PANEL_DELAY_MS);
    expect(TICK_MS).toBe(200);
  });
});
