import { describe, expect, it } from "vitest";
import { GameSession, TICK_MS, dailySeed } from "../game/session";
import { Rng, SPEC } from "../sim/sim";
import { replayRunRecord, validateRunRecord, type RunRecord } from "./record";

const ANON = "123e4567-e89b-42d3-a456-426614174000";

/** Plays a full night with a seeded pseudo-human pressing random keys. */
function playNight(seed: number, mode: "race" | "coop"): GameSession {
  const s = new GameSession(seed, mode);
  const rng = new Rng(seed + 99);
  while (!s.done) s.tick(rng.int(6));
  return s;
}

describe("game session", () => {
  it("runs exactly one night of ticks", () => {
    const s = playNight(5, "race");
    expect(s.humanActions).toHaveLength(SPEC.ticks_per_night);
    expect(s.agentActions).toHaveLength(SPEC.ticks_per_night);
    s.tick(0); // no-op after dawn
    expect(s.humanActions).toHaveLength(SPEC.ticks_per_night);
  });

  it("advances on a fixed clock regardless of frame rate", () => {
    const a = new GameSession(7, "coop");
    const b = new GameSession(7, "coop");
    for (let i = 0; i < 64; i++) a.update(15.625); // 1 s at 64 fps (exact in binary)
    for (let i = 0; i < 32; i++) b.update(31.25); // 1 s at 32 fps
    expect(a.sim.tick).toBe(Math.round(1000 / TICK_MS));
    expect(b.sim.tick).toBe(a.sim.tick);
    expect(a.sim.stateHash()).toBe(b.sim.stateHash());
  });

  it("caps catch-up after a long stall and does not tick while paused", () => {
    const s = new GameSession(3, "race");
    s.update(60_000);
    expect(s.sim.tick).toBe(5);
    s.paused = true;
    s.update(1000);
    expect(s.sim.tick).toBe(5);
  });

  it("uses the most recent held direction and queued interacts", () => {
    const s = new GameSession(11, "race");
    s.pressDir(3);
    s.pressDir(1);
    s.update(TICK_MS);
    expect(s.humanActions.at(-1)).toBe(1);
    s.releaseDir(1);
    s.update(TICK_MS);
    expect(s.humanActions.at(-1)).toBe(3);
    s.queueInteract();
    s.update(TICK_MS);
    expect(s.humanActions.at(-1)).toBe(5);
    s.releaseAll();
    s.update(TICK_MS);
    expect(s.humanActions.at(-1)).toBe(0);
  });

  it("keeps a tap that is released before the next tick", () => {
    const s = new GameSession(12, "race");
    s.pressDir(2);
    s.releaseDir(2);
    s.update(TICK_MS);
    expect(s.humanActions.at(-1)).toBe(2);
    s.update(TICK_MS);
    expect(s.humanActions.at(-1)).toBe(0);
  });

  it("gives everyone the same daily seed inside the training range", () => {
    const d = new Date("2026-12-11T05:00:00Z");
    expect(dailySeed(d)).toBe(dailySeed(new Date("2026-12-11T23:59:00Z")));
    expect(dailySeed(d)).not.toBe(dailySeed(new Date("2026-12-12T00:00:00Z")));
    expect(dailySeed(d)).toBeGreaterThanOrEqual(SPEC.seeds.train[0]);
    expect(dailySeed(d)).toBeLessThanOrEqual(SPEC.seeds.train[1]);
  });
});

describe("run records", () => {
  for (const [seed, mode] of [
    [21, "race"],
    [22, "coop"],
  ] as const) {
    it(`a ${mode} night validates and replays exactly`, () => {
      const rec = playNight(seed, mode).toRecord(ANON);
      expect(validateRunRecord(JSON.parse(JSON.stringify(rec)))).toMatchObject({ ok: true });
      expect(replayRunRecord(rec)).toEqual({ ok: true });
      expect(new TextEncoder().encode(JSON.stringify(rec)).length).toBeLessThan(8 * 1024);
    });
  }

  const good = (): RunRecord => playNight(30, "race").toRecord(ANON);

  it("replay catches an inflated score", () => {
    const rec = good();
    expect(replayRunRecord({ ...rec, humanScore: rec.humanScore + 1 })).toMatchObject({ ok: false });
  });

  it("replay catches edited agent actions", () => {
    const rec = good();
    const flipped = rec.agent[100] === "0" ? "1" : "0";
    const agent = rec.agent.slice(0, 100) + flipped + rec.agent.slice(101);
    expect(replayRunRecord({ ...rec, agent })).toEqual({ ok: false, error: "agent action differs at tick 100" });
  });

  const bad: [string, (r: RunRecord) => unknown][] = [
    ["extra field", (r) => ({ ...r, email: "a@b.c" })],
    ["wrong spec", (r) => ({ ...r, spec: "0.0.1" })],
    ["short night", (r) => ({ ...r, human: r.human.slice(1) })],
    ["bad action digit", (r) => ({ ...r, human: "9" + r.human.slice(1) })],
    ["unknown brain", (r) => ({ ...r, agentBrain: "ppo@99" })],
    ["negative score", (r) => ({ ...r, agentScore: -1 })],
    ["float seed", (r) => ({ ...r, seed: 1.5 })],
    ["non-uuid id", (r) => ({ ...r, anonId: "player-1" })],
    ["not an object", () => "hello"],
  ];
  for (const [name, mutate] of bad) {
    it(`rejects: ${name}`, () => {
      expect(validateRunRecord(mutate(good()))).toMatchObject({ ok: false });
    });
  }
});
