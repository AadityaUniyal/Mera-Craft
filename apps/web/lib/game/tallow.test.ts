/**
 * The trained Tallow shipped in public/models, played through the real GameSession,
 * against the Python reference (shared/golden/v2/play_tallow.json, written by
 * training/scripts/make_golden_play_v2.py with torch).
 */

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { forward, loadPolicy } from "../policy/net";
import { observe } from "../sim2/obs";
import { replayRunRecord, validateRunRecord } from "../runs/record";
import { MANIFEST_BRAINS, netBrain } from "./agents";
import { GameSession } from "./session";

const MODELS = resolve(__dirname, "../../public/models");
const entry = MANIFEST_BRAINS.find((b) => b.character === "tallow")!;
const bytes = readFileSync(resolve(MODELS, entry.file));
const net = loadPolicy(JSON.parse(bytes.toString("utf-8")));
const tallow = () => netBrain(entry, net, "Tallow");

interface Night {
  seed: number;
  mode: "race";
  human: string;
  agent: string;
  hashes: number[];
  human_score: number;
  agent_score: number;
  min_logit_gap: number;
}
const golden = JSON.parse(readFileSync(resolve(__dirname, "../../../../shared/golden/v2/play_tallow.json"), "utf-8")) as {
  brain: string;
  sha256: string;
  nights: Night[];
};
const ANON = "123e4567-e89b-42d3-a456-426614174000";

describe("shipped Tallow weights", () => {
  it("match the manifest (size and sha256) and the golden's brain", () => {
    expect(bytes.length).toBe(entry.bytes);
    expect(createHash("sha256").update(bytes).digest("hex")).toBe(entry.sha256);
    expect(entry.id).toBe(`tallow-ppo@${entry.sha256.slice(0, 8)}`);
    expect(golden.brain).toBe(entry.id);
    expect(golden.sha256).toBe(entry.sha256);
    expect(entry.lighter).toBe(1);
  });
});

describe("trained Tallow in GameSession vs the Python reference", () => {
  for (const n of golden.nights) {
    it(`seed ${n.seed}: every action, every tick's hash and the scores match (min logit gap ${n.min_logit_gap})`, () => {
      const s = new GameSession(n.seed, n.mode, tallow());
      let firstBad = -1;
      for (let t = 0; t < n.human.length; t++) {
        s.tick(Number(n.human[t]));
        if (firstBad < 0 && s.sim.stateHash() !== n.hashes[t]) firstBad = t;
      }
      expect(firstBad).toBe(-1);
      expect(s.agentActions.join("")).toBe(n.agent);
      expect([s.humanScore(), s.agentScore()]).toEqual([n.human_score, n.agent_score]);

      const rec = s.toRecord(ANON);
      expect(rec.agentBrain).toBe(entry.id);
      expect(validateRunRecord(rec)).toMatchObject({ ok: true });
      expect(replayRunRecord(rec)).toEqual({ ok: false, error: `no brain for ${entry.id}` });
      expect(replayRunRecord(rec, { brains: (id) => (id === entry.id ? tallow() : undefined) })).toEqual({ ok: true });
    });
  }

  it("is cheap enough to run on the main thread (time per decision, logged)", () => {
    const s = new GameSession(golden.nights[0].seed, "race");
    const times: number[] = [];
    for (let t = 0; t < 300; t++) {
      const t0 = performance.now();
      forward(net, observe(s.sim, "lighter", 1));
      times.push(performance.now() - t0);
      s.tick(0);
    }
    times.sort((a, b) => a - b);
    const p50 = times[150];
    const p99 = times[297];
    console.log(`Tallow decision (observe + forward), Node: p50 ${p50.toFixed(3)} ms, p99 ${p99.toFixed(3)} ms`);
    expect(p99).toBeLessThan(50); // a loose bound; the tick budget is 200 ms
  });
});
