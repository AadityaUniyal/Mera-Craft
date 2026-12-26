/**
 * The trained Shades shipped in public/models, played through the real GameSession, against the
 * Python reference (shared/golden/v2/play_shades.json, written by
 * training/scripts/make_golden_play_v2.py with torch and portable.SampledShades).
 */

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { forward, loadPolicy } from "../policy/net";
import { replayRunRecord, validateRunRecord } from "../runs/record";
import { Rng } from "../sim/sim";
import { observe } from "../sim2/obs";
import { MANIFEST_BRAINS, SCRIPTED_SHADES, netBrain, netShadeBrain } from "./agents";
import { GameSession } from "./session";

const MODELS = resolve(__dirname, "../../public/models");
const load = (character: string) => {
  const entry = MANIFEST_BRAINS.find((b) => b.character === character)!;
  const bytes = readFileSync(resolve(MODELS, entry.file));
  return { entry, bytes, net: loadPolicy(JSON.parse(bytes.toString("utf-8"))) };
};
const shades = load("shades");
const tallow = load("tallow");
const shadeBrain = (seed: number) => netShadeBrain(shades.entry, shades.net, seed, "Shades");
const tallowBrain = () => netBrain(tallow.entry, tallow.net, "Tallow");

interface Night {
  seed: number;
  mode: "race" | "coop";
  human: string;
  agent: string;
  hashes: number[];
  human_score: number;
  agent_score: number;
  shade_draws: number;
  min_cdf_margin: number;
  min_logit_gap?: number;
}
const golden = JSON.parse(readFileSync(resolve(__dirname, "../../../../shared/golden/v2/play_shades.json"), "utf-8")) as {
  brain: string;
  shade_brain: string;
  shade_sha256: string;
  nights: Night[];
};
const ANON = "123e4567-e89b-42d3-a456-426614174000";

const session = (n: { seed: number; mode: "race" | "coop" }) =>
  new GameSession(n.seed, n.mode, n.mode === "race" ? tallowBrain() : undefined, shadeBrain(n.seed));

describe("shipped Shade weights", () => {
  it("match the manifest (size and sha256) and the golden's brain", () => {
    expect(shades.bytes.length).toBe(shades.entry.bytes);
    expect(createHash("sha256").update(shades.bytes).digest("hex")).toBe(shades.entry.sha256);
    expect(shades.entry.id).toBe(`shades-ppo@${shades.entry.sha256.slice(0, 8)}`);
    expect(shades.entry.role).toBe("shade");
    expect(shades.entry.greedy).toBe(false);
    expect(shades.net.nActions).toBe(5);
    expect(golden.shade_brain).toBe(shades.entry.id);
    expect(golden.shade_sha256).toBe(shades.entry.sha256);
    expect(golden.brain).toBe(tallow.entry.id);
  });

  it("refuse the wrong role", () => {
    expect(() => netShadeBrain(tallow.entry, tallow.net, 1, "x")).toThrow(/not a Shade brain/);
    expect(() => netBrain(shades.entry, shades.net, "x")).toThrow(/not a lighter brain/);
  });
});

describe("trained Shades in GameSession vs the Python reference", () => {
  for (const n of golden.nights) {
    it(`${n.mode} seed ${n.seed}: every tick's hash, the agent's actions and the scores match (${n.shade_draws} draws, min CDF margin ${n.min_cdf_margin})`, () => {
      const s = session(n);
      let firstBad = -1;
      for (let t = 0; t < n.human.length; t++) {
        s.tick(Number(n.human[t]));
        if (firstBad < 0 && s.sim.stateHash() !== n.hashes[t]) firstBad = t;
      }
      expect(firstBad).toBe(-1);
      expect(s.agentActions.join("")).toBe(n.agent);
      expect([s.humanScore(), s.agentScore()]).toEqual([n.human_score, n.agent_score]);

      const rec = s.toRecord(ANON);
      expect(rec.v).toBe(3);
      expect(rec.shadeBrain).toBe(shades.entry.id);
      expect(validateRunRecord(JSON.parse(JSON.stringify(rec)))).toMatchObject({ ok: true });
      const brains = (id: string) => (id === tallow.entry.id ? tallowBrain() : undefined);
      expect(replayRunRecord(rec, { brains })).toEqual({ ok: false, error: `no shade brain for ${shades.entry.id}` });
      const shadeBrains = (id: string, seed: number) => (id === shades.entry.id ? shadeBrain(seed) : undefined);
      expect(replayRunRecord(rec, { brains, shadeBrains })).toEqual({ ok: true });
    });
  }

  it("differ from the scripted Shades on the same night (the brain is really in use)", () => {
    const n = golden.nights[0];
    const s = new GameSession(n.seed, n.mode, tallowBrain(), SCRIPTED_SHADES);
    for (let t = 0; t < n.human.length; t++) s.tick(Number(n.human[t]));
    expect(s.sim.stateHash()).not.toBe(n.hashes[n.hashes.length - 1]);
  });

  it("is cheap enough to run on the main thread (time per Shade decision, logged)", () => {
    const s = session({ seed: 21, mode: "coop" });
    const times: number[] = [];
    const rng = new Rng(5);
    while (!s.done && times.length < 300) {
      if (s.sim.shades.length) {
        const t0 = performance.now();
        forward(shades.net, observe(s.sim, "shade", 0));
        times.push(performance.now() - t0);
      }
      s.tick(rng.int(5));
    }
    times.sort((a, b) => a - b);
    const p50 = times[Math.floor(times.length / 2)];
    const p99 = times[Math.floor(times.length * 0.99)];
    console.log(`Shade decision (observe + forward), Node: p50 ${p50.toFixed(3)} ms, p99 ${p99.toFixed(3)} ms over ${times.length}`);
    expect(p99).toBeLessThan(50); // up to 3 Shades plus Tallow per tick; the tick budget is 200 ms
  });
});
