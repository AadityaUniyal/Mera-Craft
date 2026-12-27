/**
 * Rooms over the simulated network: codes, seating, refusals, and a whole night started from the
 * lobby (two players, then lockstep on the same link) that matches one-player /play.
 */

import { describe, expect, it } from "vitest";
import { Rng } from "../sim/sim";
import { newPlaySim } from "../game/play";
import { Cast } from "../sim2/brains";
import { ACT_STAY, SPEC } from "../sim2/sim";
import { LockstepPeer, type Room } from "./lockstep";
import { LoopbackNet } from "./loopback";
import {
  CODE_ALPHABET,
  CODE_LENGTH,
  GuestLobby,
  HostLobby,
  MAX_PLAYERS,
  PROTOCOL,
  isLobbyMsg,
  lockstepTransport,
  newRoomCode,
  normalizeCode,
  type Wire,
} from "./room";

const BRAINS = { lighter1: "none", shades: "scripted-shades@1" };
const settle = (net: LoopbackNet<Wire>) => net.advance(1000);

describe("room codes", () => {
  it("are five characters from an alphabet without look-alikes", () => {
    const r = new Rng(3);
    for (let i = 0; i < 200; i++) {
      const c = newRoomCode(() => r.next() / Rng.M);
      expect(c).toHaveLength(CODE_LENGTH);
      expect(normalizeCode(c)).toBe(c);
    }
    for (const bad of "01IOLS5") expect(CODE_ALPHABET.includes(bad)).toBe(false);
  });

  it("are read forgivingly and rejected when they cannot be codes", () => {
    expect(normalizeCode(" k7x-qm ")).toBe("K7XQM");
    expect(normalizeCode("K7XQ")).toBeNull();
    expect(normalizeCode("K7XQMM")).toBeNull();
    expect(normalizeCode("K7XQ0")).toBeNull();
  });
});

describe("lobby", () => {
  it("seats a guest, shares the mode, and starts both peers with the same room", () => {
    const net = new LoopbackNet<Wire>(50, 20, 1);
    const host = new HostLobby(net.endpoint("A"));
    const guest = new GuestLobby(net.endpoint("B"));
    guest.hello();
    settle(net);
    expect(host.seats).toEqual({ A: 0, B: 1 });
    expect(guest.host).toBe("A");
    expect(guest.seat).toBe(1);
    host.setMode("coop");
    settle(net);
    expect(guest.mode).toBe("coop");
    const room = host.start(4711, BRAINS);
    settle(net);
    expect(guest.started?.room).toEqual(room);
    expect(room).toMatchObject({ seed: 4711, mode: "coop", host: "A", seats: { A: 0, B: 1 } });
  });

  it("refuses a guest when the room is full, already started, or on another protocol", () => {
    const net = new LoopbackNet<Wire>(30, 0, 2);
    const host = new HostLobby(net.endpoint("A"));
    const ids = ["B", "C", "D"];
    const guests = ids.map((id) => new GuestLobby(net.endpoint(id)));
    for (const g of guests) g.hello();
    settle(net);
    expect(host.players).toBe(MAX_PLAYERS);
    expect(guests.filter((g) => g.refused === "full")).toHaveLength(ids.length - (MAX_PLAYERS - 1));

    const old = net.endpoint("E");
    let answer: Wire | null = null;
    old.onMessage((m) => (answer = m));
    old.send({ k: "hello", v: PROTOCOL + 1 }, "A");
    settle(net);
    expect(answer).toEqual({ k: "refuse", v: PROTOCOL, why: "version" });

    host.start(21, BRAINS);
    const late = new GuestLobby(net.endpoint("F"));
    late.hello();
    settle(net);
    expect(late.refused).toBe("started");
  });

  it("frees a seat when a guest leaves before the start, and tells a guest the host left", () => {
    const net = new LoopbackNet<Wire>(30, 0, 3);
    const host = new HostLobby(net.endpoint("A"));
    const b = new GuestLobby(net.endpoint("B"));
    b.hello();
    settle(net);
    net.disconnect("B");
    settle(net);
    expect(host.seats).toEqual({ A: 0 });
    const c = new GuestLobby(net.endpoint("C"));
    c.hello();
    settle(net);
    expect(c.seat).toBe(1);
    net.disconnect("A");
    expect(c.hostLeft).toBe(true);
  });

  it("ignores malformed messages and a start from someone who is not the host", () => {
    const net = new LoopbackNet<Wire>(30, 0, 4);
    const host = new HostLobby(net.endpoint("A"));
    const guest = new GuestLobby(net.endpoint("B"));
    const mallory = net.endpoint("M");
    guest.hello();
    settle(net);
    const junk: unknown[] = [
      null,
      "hello",
      { k: "hello" },
      { k: "lobby", v: PROTOCOL, mode: "chaos", seats: {} },
      { k: "start", v: PROTOCOL, room: { seed: -1 }, brains: BRAINS },
      { k: "in", slot: 0, tick: 1e9, a: 1 },
    ];
    for (const j of junk) mallory.send(j as Wire);
    const forged: Room = { seed: 1, mode: "race", host: "M", seats: { M: 0, B: 1 }, delay: 2 };
    mallory.send({ k: "start", v: PROTOCOL, room: forged, brains: BRAINS }, "B");
    settle(net);
    expect(guest.started).toBeNull();
    expect(guest.host).toBe("A");
    expect(host.seats).toEqual({ A: 0, B: 1 });
    for (const j of junk.slice(0, 5)) expect(isLobbyMsg(j)).toBe(false);
  });
});

describe("a night started from the lobby", () => {
  for (const mode of ["race", "coop"] as const) {
    it(`${mode}: both players finish in step and match one-player /play fed the same inputs`, () => {
      const net = new LoopbackNet<Wire>(70, 60, 5);
      const linkA = net.endpoint("A");
      const linkB = net.endpoint("B");
      // Lockstep transports are made when the links open, before the start, as the page does.
      const lsA = lockstepTransport(linkA);
      const lsB = lockstepTransport(linkB);
      const host = new HostLobby(linkA);
      const guest = new GuestLobby(linkB);
      guest.hello();
      settle(net);
      host.setMode(mode);
      const room = host.start(977, BRAINS);
      const scriptA = Array.from({ length: SPEC.ticks_per_night }, (_, i) => (i * 7) % 8);
      const scriptB = Array.from({ length: SPEC.ticks_per_night }, (_, i) => (i * 5 + 3) % 8);
      const a = new LockstepPeer({ room, transport: lsA, opening: scriptA.slice(0, room.delay) });
      a.sample = (sim) => scriptA[sim.tick + room.delay] ?? ACT_STAY;
      a.start();
      // The guest builds its peer only after the start has arrived; anything sent before is kept.
      let b: LockstepPeer | null = null;
      for (let i = 0; i < 80000 && !(a.done && b?.done); i++) {
        net.advance(16.7);
        if (!b && guest.started) {
          b = new LockstepPeer({ room: guest.started.room, transport: lsB, opening: scriptB.slice(0, room.delay) });
          b.sample = (sim) => scriptB[sim.tick + room.delay] ?? ACT_STAY;
          b.start();
        }
        a.update(16.7);
        b?.update(16.7);
        if (a.desync || b?.desync) break;
      }
      net.advance(5000);
      expect(a.desync).toBeNull();
      expect(b!.desync).toBeNull();
      expect(a.done && b!.done).toBe(true);
      // Reference: one sim, the same two players' actions, scripted cast for everyone else.
      const ref = newPlaySim(977, mode);
      const cast = new Cast(ref, 977);
      while (!ref.done) {
        const t = ref.tick;
        const x = cast.actions(ref, new Map([[0, scriptA[t]], [1, scriptB[t]]]));
        ref.step(x.lighters, x.shades, x.thief, x.merchant);
      }
      expect(a.sim.stateHash()).toBe(ref.stateHash());
      expect(b!.sim.stateHash()).toBe(ref.stateHash());
    });
  }
});
