/**
 * Own-Keeper prediction (Phase 7.3): the predicted path is exactly the sim's except when a Shade
 * catches the Keeper inside the window; with prediction on, the drawn Keeper starts moving within
 * a frame of the key press and settles on the confirmed cell afterwards.
 */

import { describe, expect, it } from "vitest";
import { Rng } from "../sim/sim";
import { newPlaySim } from "../game/play";
import { Cast } from "../sim2/brains";
import { ACT_STAY, SPEC } from "../sim2/sim";
import { LoopbackNet } from "./loopback";
import { NetSession } from "./netSession";
import { predictPath } from "./predict";
import { lockstepTransport, type Wire } from "./room";
import type { Room } from "./lockstep";

describe("predictPath", () => {
  for (const seed of [21, 977, 4711]) {
    it(`seed ${seed}: matches the sim over every 3-tick window without a catch, and differs only with one`, () => {
      const sim = newPlaySim(seed, "race");
      const cast = new Cast(sim, seed);
      const r = new Rng(seed + 5);
      // Random walk for lighter 0 (moves, interact, stay), scripted cast for everything else.
      const script = Array.from({ length: SPEC.ticks_per_night + 3 }, () => (r.int(4) === 0 ? ACT_STAY : 1 + r.int(4)));
      const W = 3;
      const pending: { t: number; path: { x: number; y: number }[] }[] = [];
      let exact = 0;
      let caughtWindows = 0;
      let wrongWithCatch = 0;
      const caughtAt = new Set<number>();
      while (!sim.done) {
        const t = sim.tick;
        pending.push({ t, path: predictPath(sim, 0, script.slice(t, t + W)) });
        const a = cast.actions(sim, new Map([[0, script[t]]]));
        const res = sim.step(a.lighters, a.shades, a.thief, a.merchant);
        if (res.events.some((e) => e.type === "caught" && e.lighter === 0)) caughtAt.add(t);
        while (pending.length && pending[0].t + W <= sim.tick) {
          const p = pending.shift()!;
          const lt = sim.lighters[0];
          const ok = p.path[W].x === lt.x && p.path[W].y === lt.y;
          const caught = [...Array(W).keys()].some((k) => caughtAt.has(p.t + k));
          if (caught) {
            caughtWindows++;
            if (!ok) wrongWithCatch++;
          } else {
            expect(ok, `tick ${p.t}: predicted ${JSON.stringify(p.path[W])}, sim ${lt.x},${lt.y}`).toBe(true);
            exact++;
          }
        }
      }
      // Every window was checked: exact, or it contains a catch.
      expect(exact + caughtWindows).toBe(SPEC.ticks_per_night - W + 1);
      expect(exact).toBeGreaterThan(caughtWindows);
      // Shades do catch a random walker, and a catch can make the prediction wrong.
      expect(caughtWindows).toBeGreaterThan(0);
      expect(wrongWithCatch).toBeGreaterThan(0);
    });
  }
});

function room(predict: boolean, latency: number) {
  let now = 0;
  const clock = () => now;
  const net = new LoopbackNet<Wire>(latency, 0, 3);
  const r: Room = { seed: 977, mode: "race", host: "A", seats: { A: 0, B: 1 }, delay: 2 };
  const a = new NetSession(r, lockstepTransport(net.endpoint("A")), { now: clock, predict });
  const b = new NetSession(r, lockstepTransport(net.endpoint("B")), { now: clock, predict });
  a.start();
  b.start();
  const frame = () => {
    now += 1000 / 60;
    net.advance(1000 / 60);
    a.update();
    b.update();
  };
  return { a, b, frame, time: () => now };
}

/** Frames from a key press until the drawn own Keeper has moved 0.05 cells. */
function pressAndWatch(s: NetSession, frame: () => void, dir: number): number {
  const v0 = s.lighterView(s.peer.slot);
  const x0 = v0.prev.x + (v0.cur.x - v0.prev.x) * v0.alpha;
  const y0 = v0.prev.y + (v0.cur.y - v0.prev.y) * v0.alpha;
  s.pressDir(dir);
  for (let f = 1; f < 200; f++) {
    frame();
    const v = s.lighterView(s.peer.slot);
    const x = v.prev.x + (v.cur.x - v.prev.x) * v.alpha;
    const y = v.prev.y + (v.cur.y - v.prev.y) * v.alpha;
    if (Math.hypot(x - x0, y - y0) >= 0.05) {
      s.releaseDir(dir);
      return f;
    }
  }
  s.releaseDir(dir);
  return Infinity;
}

/** A direction lighter `slot` can walk from its predicted cell. */
function openDir(s: NetSession): number {
  const p = s.predictedNow()!;
  const x = Math.round(p.x);
  const y = Math.round(p.y);
  for (let d = 1; d <= 4; d++) if (s.sim.lmask[y][x][d - 1]) return d;
  return 1;
}

describe("NetSession prediction", () => {
  it("the drawn own Keeper moves within two frames of a key press with prediction, and only after the delay without", () => {
    for (const predict of [true, false]) {
      const { a, b, frame } = room(predict, 80);
      for (let i = 0; i < 120; i++) frame(); // let the guest's clock start
      const frames: number[] = [];
      for (const s of [a, b]) {
        for (let k = 0; k < 6; k++) {
          for (let i = 0; i < 37 + k * 5; i++) frame(); // presses land at different points of a tick
          frames.push(pressAndWatch(s, frame, openDir(s)));
          for (let i = 0; i < 60; i++) frame();
        }
      }
      const ms = frames.map((f) => (f * 1000) / 60);
      if (predict) expect(Math.max(...ms)).toBeLessThanOrEqual((2 * 1000) / 60 + 0.01);
      else expect(Math.min(...ms)).toBeGreaterThanOrEqual(2 * 200 - 1000 / 60);
    }
  });

  it("after the keys are released, the drawn Keeper settles exactly on the confirmed cell", () => {
    const { a, b, frame } = room(true, 60);
    for (let i = 0; i < 120; i++) frame();
    for (const s of [a, b]) {
      s.pressDir(openDir(s));
      for (let i = 0; i < 40; i++) frame();
      s.releaseAll();
    }
    for (let i = 0; i < 120; i++) frame();
    for (const s of [a, b]) {
      const v = s.lighterView(s.peer.slot);
      const lt = s.sim.lighters[s.peer.slot];
      expect(v.prev).toEqual({ x: lt.x, y: lt.y });
      expect(s.prediction.checked).toBeGreaterThan(0);
    }
  });
});
