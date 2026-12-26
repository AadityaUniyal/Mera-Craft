import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  DAWN_MOVE_S,
  EmberPool,
  FLARE_S,
  HITSTOP_MS,
  QUALITY,
  SHAKE_S,
  dawnCamera,
  dawnMix,
  flare,
  fxRandom,
  lanternChanges,
  lanternTally,
  readQuality,
  shakeOffset,
} from "./feel";
import { GameSession, TICK_MS } from "./session";

describe("feel curves", () => {
  it("shake fades to zero and is deterministic", () => {
    expect(shakeOffset(-0.1)).toEqual([0, 0]);
    expect(shakeOffset(SHAKE_S)).toEqual([0, 0]);
    expect(shakeOffset(0.1)).toEqual(shakeOffset(0.1));
    const early = Math.hypot(...shakeOffset(0.02));
    const late = Math.hypot(...shakeOffset(SHAKE_S * 0.9));
    expect(late).toBeLessThan(early + 1e-9);
  });

  it("flare rises fast, then fades to zero", () => {
    expect(flare(0)).toBe(0);
    expect(flare(0.08)).toBeCloseTo(1);
    expect(flare(FLARE_S / 2)).toBeGreaterThan(0);
    expect(flare(FLARE_S)).toBe(0);
  });

  it("the dawn camera starts at the play view, ends lower, and stops moving", () => {
    const base = { pos: { x: 0, y: 30, z: 18 }, target: { x: 0, y: 0, z: 0.6 } };
    expect(dawnCamera(base, 0)).toEqual(base);
    const end = dawnCamera(base, DAWN_MOVE_S);
    expect(end.pos.y).toBeLessThan(base.pos.y * 0.5);
    expect(dawnCamera(base, DAWN_MOVE_S * 2)).toEqual(end);
    expect(dawnMix(0)).toBe(0);
    expect(dawnMix(DAWN_MOVE_S)).toBe(1);
  });

  it("finds lanterns that brightened or dimmed, and tallies them by side", () => {
    expect(lanternChanges([0, 3, 2], [2, 3, 1])).toEqual({ up: [0], down: [2] });
    const ls = [
      { light: 4, owner: 0 },
      { light: 0, owner: -1 },
      { light: 2, owner: 1 },
      { light: 1, owner: 0 },
    ];
    expect(lanternTally(ls, 0)).toEqual({ mine: 2, rival: 1, dark: 1 });
  });
});

describe("ember pool", () => {
  it("never grows, recycles the oldest when full, and kills embers at end of life", () => {
    const pool = new EmberPool(4);
    for (let i = 0; i < 4; i++) pool.spawn({ x: i, y: 0, z: 0 }, { x: 0, y: 1, z: 0 }, 1 + i, 0.1);
    expect(pool.count()).toBe(4);
    pool.step(0.5);
    const slot = pool.spawn({ x: 9, y: 0, z: 0 }, { x: 0, y: 0, z: 0 }, 1, 0.1);
    expect(slot).toBe(0); // the one with the largest share of its life used
    expect(pool.count()).toBe(4);
    pool.step(10);
    expect(pool.count()).toBe(0);
    expect(pool.sizeOf(0)).toBe(0);
  });

  it("embers rise and shrink", () => {
    const pool = new EmberPool(1);
    pool.spawn({ x: 0, y: 1, z: 0 }, { x: 0, y: 0, z: 0 }, 2, 0.2);
    pool.step(0.5);
    expect(pool.pos[1]).toBeGreaterThan(1);
    expect(pool.sizeOf(0)).toBeLessThan(0.2);
  });

  it("the effect generator is deterministic and in [0, 1)", () => {
    const a = fxRandom(7);
    const b = fxRandom(7);
    for (let i = 0; i < 100; i++) {
      const x = a();
      expect(x).toBe(b());
      expect(x).toBeGreaterThanOrEqual(0);
      expect(x).toBeLessThan(1);
    }
  });
});

describe("quality presets", () => {
  it("Low is cheaper on every axis and is read back from storage", () => {
    expect(QUALITY.low.particles).toBeLessThan(QUALITY.high.particles);
    expect(QUALITY.low.dpr[1]).toBeLessThanOrEqual(QUALITY.high.dpr[1]);
    expect(QUALITY.low.characterLights).toBe(false);
    expect(readQuality({ getItem: () => "low" })).toBe("low");
    expect(readQuality({ getItem: () => "ultra" })).toBe("high");
    expect(readQuality(null)).toBe("high");
  });
});

describe("hitstop", () => {
  const golden = JSON.parse(readFileSync(resolve(__dirname, "../../../../shared/golden/v2/play.json"), "utf-8")) as {
    nights: { seed: number; mode: "race" | "coop"; human: string; hashes: number[] }[];
  };

  it("holds the clock after the human is caught, without changing what happens on each tick", () => {
    // Find a golden night where the human (lighter 0) is caught.
    let found: { n: (typeof golden.nights)[number]; t: number } | null = null;
    for (const n of golden.nights) {
      const s = new GameSession(n.seed, n.mode);
      for (let t = 0; t < n.human.length && !found; t++) {
        s.tick(Number(n.human[t]));
        if (s.lastCatchTick === s.sim.tick) found = { n, t };
      }
      if (found) break;
    }
    expect(found).not.toBeNull();
    const { n, t } = found!;

    const s = new GameSession(n.seed, n.mode);
    for (let k = 0; k <= t; k++) s.tick(Number(n.human[k]));
    expect(s.sim.stateHash()).toBe(n.hashes[t]); // same state as the golden night
    expect(s.hitstopMs).toBe(HITSTOP_MS);

    const tick = s.sim.tick;
    s.update(HITSTOP_MS - 20); // all of it goes to the hitstop
    expect(s.sim.tick).toBe(tick);
    s.update(TICK_MS); // 20 ms finish the hitstop, the rest is not yet a full tick
    expect(s.sim.tick).toBe(tick);
    expect(s.hitstopMs).toBe(0);
    expect(s.alpha).toBeLessThanOrEqual(1);
    s.update(20);
    expect(s.sim.tick).toBe(tick + 1);
  });
});
