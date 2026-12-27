/**
 * NetSession on a fake clock: two browsers' sessions over the simulated network, driven the way
 * the page drives them (animation frames plus a timer calling pump()), finish in step, and keep
 * the renderer's previous-tick snapshot and this screen's catches right.
 */

import { describe, expect, it } from "vitest";
import { LoopbackNet } from "./loopback";
import { NetSession } from "./netSession";
import { lockstepTransport, type Wire } from "./room";
import type { Room } from "./lockstep";

describe("NetSession", () => {
  it("two sessions on one clock, pumped by frames and a timer, finish the night in step", () => {
    let now = 0;
    const clock = () => now;
    const net = new LoopbackNet<Wire>(60, 40, 9);
    const room: Room = { seed: 21, mode: "race", host: "A", seats: { A: 0, B: 1 }, delay: 2 };
    const a = new NetSession(room, lockstepTransport(net.endpoint("A")), { now: clock });
    const b = new NetSession(room, lockstepTransport(net.endpoint("B")), { now: clock });
    expect(a.lighter1Person).toBe(true);
    a.start();
    b.start();
    let moved = 0;
    for (let i = 0; i < 20000 && !(a.done && b.done); i++) {
      now += 16.7;
      net.advance(16.7);
      // Hold "east" on A for a while, tap interact on B now and then.
      if (i === 30) a.pressDir(3);
      if (i === 200) a.releaseDir(3);
      if (i % 97 === 0) b.queueInteract();
      const before = a.sim.tick;
      const x0 = a.sim.lighters[0].x;
      a.update();
      if (i % 3 === 0) a.pump(); // the timer, between frames: must not double-count time
      b.update();
      if (a.sim.tick !== before) {
        expect(a.prev.lighters[0].x).toBe(x0);
        if (a.sim.lighters[0].x !== x0) moved++;
      }
    }
    net.advance(5000);
    expect(a.done && b.done).toBe(true);
    expect(a.peer.desync).toBeNull();
    expect(b.peer.desync).toBeNull();
    expect(a.sim.stateHash()).toBe(b.sim.stateHash());
    expect(moved).toBeGreaterThan(0);
    // Real time: a 900-tick night at 5 Hz takes about 180 s, not less, however often it is pumped.
    expect(now / 1000).toBeGreaterThan(179);
    expect(now / 1000).toBeLessThan(185);
    for (const s of [a, b]) {
      const mine = s.sim.lighters[s.peer.slot];
      expect(s.scores().mine).toBe(s.sim.teamScore(mine.team));
    }
  });
});
