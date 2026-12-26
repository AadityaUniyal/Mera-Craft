import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { GameSession, PLAY_LAYOUT, TICK_MS, dailySeed } from "../game/session";
import { ScriptedBrain } from "../sim/brains";
import { Rng, SPEC as SPEC_V1, Sim as SimV1 } from "../sim/sim";
import { N_LIGHTER_ACTIONS, SPEC } from "../sim2/sim";
import { replayRunRecord, validateRunRecord, type RunRecord } from "./record";

const ANON = "123e4567-e89b-42d3-a456-426614174000";

/** Plays a full night with a seeded pseudo-human pressing random keys. */
function playNight(seed: number, mode: "race" | "coop"): GameSession {
  const s = new GameSession(seed, mode);
  const rng = new Rng(seed + 99);
  while (!s.done) s.tick(rng.int(N_LIGHTER_ACTIONS));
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
    s.queueTool();
    s.update(TICK_MS);
    expect(s.humanActions.at(-1)).toBe(6);
    s.queuePing();
    s.update(TICK_MS);
    expect(s.humanActions.at(-1)).toBe(7);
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

  it("writes version 3 with the scripted Shades by default", () => {
    const rec = good();
    expect(rec.v).toBe(3);
    expect(rec.shadeBrain).toBe("scripted-shades@1");
  });

  it("still accepts and replays a version 2 record (scripted Shades implied)", () => {
    const { shadeBrain: _drop, ...v2 } = { ...good(), v: 2 };
    expect(_drop).toBe("scripted-shades@1");
    expect(validateRunRecord(JSON.parse(JSON.stringify(v2)))).toMatchObject({ ok: true });
    expect(replayRunRecord(v2 as RunRecord)).toEqual({ ok: true });
  });

  const bad: [string, (r: RunRecord) => unknown][] = [
    ["extra field", (r) => ({ ...r, email: "a@b.c" })],
    ["wrong spec", (r) => ({ ...r, spec: "0.0.1" })],
    ["short night", (r) => ({ ...r, human: r.human.slice(1) })],
    ["bad action digit", (r) => ({ ...r, human: "8" + r.human.slice(1) })],
    ["v1 spec on a v3 record", (r) => ({ ...r, spec: SPEC_V1.version })],
    ["v1 brain on a v3 record", (r) => ({ ...r, agentBrain: "scripted@1" })],
    ["unknown brain", (r) => ({ ...r, agentBrain: "ppo@99" })],
    ["unknown shade brain", (r) => ({ ...r, shadeBrain: "shades-ppo@00000000" })],
    ["v3 record without a shade brain", (r) => ({ ...r, shadeBrain: undefined })],
    ["shade brain on a v2 record", (r) => ({ ...r, v: 2 })],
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

describe("run records, version 1 (sim v1 nights from earlier builds)", () => {
  /** Builds a v1 record the way the Week 2 build did. */
  function v1Record(seed: number, mode: "race" | "coop"): RunRecord {
    const sim = new SimV1(seed, mode === "coop");
    const agent = new ScriptedBrain(seed, 1);
    const rng = new Rng(seed + 99);
    const human: number[] = [];
    const ag: number[] = [];
    while (!sim.done) {
      const h = rng.int(6);
      const a = agent.act(sim, 1);
      sim.step([h, a]);
      human.push(h);
      ag.push(a);
    }
    return {
      v: 1,
      spec: SPEC_V1.version,
      seed,
      mode,
      agentBrain: "scripted@1",
      human: human.join(""),
      agent: ag.join(""),
      humanScore: sim.teamScore(sim.lighters[0].team),
      agentScore: sim.teamScore(sim.lighters[1].team),
      anonId: ANON,
    };
  }

  it("still validates and replays", () => {
    const rec = v1Record(41, "race");
    expect(validateRunRecord(rec)).toMatchObject({ ok: true });
    expect(replayRunRecord(rec)).toEqual({ ok: true });
    expect(replayRunRecord({ ...rec, agentScore: rec.agentScore + 1 })).toMatchObject({ ok: false });
  });

  it("rejects v2 actions in a v1 record", () => {
    const rec = v1Record(42, "coop");
    expect(validateRunRecord({ ...rec, human: "7" + rec.human.slice(1) })).toMatchObject({ ok: false });
  });
});

interface PlayNight {
  seed: number;
  mode: "race" | "coop";
  human: string;
  agent: string;
  hashes: number[];
  human_score: number;
  agent_score: number;
}
const play = JSON.parse(readFileSync(resolve(__dirname, "../../../../shared/golden/v2/play.json"), "utf-8")) as {
  spec: string;
  layout: string[];
  nights: PlayNight[];
};

describe("play session vs the Python reference (shared/golden/v2/play.json)", () => {
  it("uses the same spec and district", () => {
    expect(play.spec).toBe(SPEC.version);
    expect(play.layout).toEqual([...PLAY_LAYOUT]);
  });

  for (const n of play.nights) {
    it(`seed ${n.seed} ${n.mode}: every tick's state hash, the agent's actions and the scores match`, () => {
      const s = new GameSession(n.seed, n.mode);
      let firstBad = -1;
      for (let t = 0; t < n.human.length; t++) {
        s.tick(Number(n.human[t]));
        if (firstBad < 0 && s.sim.stateHash() !== n.hashes[t]) firstBad = t;
      }
      expect(firstBad).toBe(-1);
      expect(s.done).toBe(true);
      expect(s.agentActions.join("")).toBe(n.agent);
      expect([s.humanScore(), s.agentScore()]).toEqual([n.human_score, n.agent_score]);
      const rec = s.toRecord(ANON);
      expect(validateRunRecord(rec)).toMatchObject({ ok: true });
      expect(replayRunRecord(rec)).toEqual({ ok: true });
    });
  }
});
