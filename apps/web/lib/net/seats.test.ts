/**
 * Seats that change during a night (Phase 7.4), over the simulated network:
 *
 * - A guest who leaves: the host stops waiting and lighter 1 goes back to its brain. The host's
 *   night is exactly the one-player rules fed the guest's inputs up to the takeover tick and the
 *   brain after it (same per-tick decisions, same state hash at dawn).
 * - A guest whose inputs stop arriving: dropped after dropAfterMs, told so, and still in step.
 * - A player joining mid-night: replays the host's log at once, is verified by the hash checks it
 *   passes, and controls the lighter from the tick the host named.
 * - The lobby: a hello during the night gets `join` while a seat is free, `full` or `started` otherwise.
 */

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { loadPolicy } from "../policy/net";
import { Rng } from "../sim/sim";
import { MANIFEST_BRAINS, decideTick, netBrain, netShadeBrain, type AgentBrain } from "../game/agents";
import { newPlaySim } from "../game/play";
import { Cast } from "../sim2/brains";
import { ACT_STAY, SPEC } from "../sim2/sim";
import { DEFAULT_DROP_AFTER_MS, LockstepPeer, type Frame, type Msg, type Room } from "./lockstep";
import { LoopbackNet } from "./loopback";
import { GuestLobby, HostLobby, lockstepTransport, type LobbyMsg, type Wire } from "./room";

const MODELS = resolve(__dirname, "../../public/models");
const load = (character: string) => {
  const entry = MANIFEST_BRAINS.find((b) => b.character === character)!;
  return { entry, net: loadPolicy(JSON.parse(readFileSync(resolve(MODELS, entry.file), "utf-8"))) };
};
const tallow = load("tallow");
const shades = load("shades");

const FRAME_MS = 16.7;
const script = (seed: number) => {
  const r = new Rng(seed);
  return Array.from({ length: SPEC.ticks_per_night + 10 }, () => r.int(SPEC.lighter_actions.length));
};

/** Tallow's trained brain, noting every tick it was asked to play lighter 1. */
function recordingBrain(): { brain: AgentBrain; ticks: number[] } {
  const inner = netBrain(tallow.entry, tallow.net, "Tallow");
  const ticks: number[] = [];
  return { ticks, brain: { ...inner, act: (sim) => (ticks.push(sim.tick), inner.act(sim)) } };
}

/** One host (A, lighter 0) and one guest (B, lighter 1) on a race night with the trained brains. */
function room2(seed: number, latency = 60, jitter = 20) {
  const net = new LoopbackNet<Msg>(latency, jitter, seed);
  const room: Room = { seed, mode: "race", host: "A", seats: { A: 0, B: 1 }, delay: 2 };
  const rec = recordingBrain();
  const host = new LockstepPeer({ room, transport: net.endpoint("A"), brain: rec.brain, shadeBrain: netShadeBrain(shades.entry, shades.net, seed, "Shades") });
  const guest = new LockstepPeer({ room, transport: net.endpoint("B") });
  const a = script(seed * 3 + 1);
  const b = script(seed * 3 + 2);
  host.sample = (sim) => a[sim.tick];
  guest.sample = (sim) => b[sim.tick];
  const frames: Frame[] = [];
  host.onTick = (f) => frames.push(f);
  host.start();
  guest.start();
  const peers: LockstepPeer[] = [host, guest];
  const step = () => {
    net.advance(FRAME_MS);
    for (const p of peers) p.update(FRAME_MS);
  };
  return { net, room, host, guest, peers, rec, a, b, frames, step };
}

/** What a player with this script did at tick t: they chose it `delay` ticks earlier; the opening stays. */
const played = (s: number[], t: number, delay = 2) => (t < delay ? ACT_STAY : s[t - delay]);

/** The night under the one-player rules: lighter 0 plays `a`, lighter 1 `guestAction` (null: the brain). */
function reference(seed: number, a: number[], guestAction: (t: number) => number | null) {
  const sim = newPlaySim(seed, "race");
  const cast = new Cast(sim, seed);
  const brain = netBrain(tallow.entry, tallow.net, "Tallow");
  const shadeBrain = netShadeBrain(shades.entry, shades.net, seed, "Shades");
  while (!sim.done) {
    const humans = new Map([[0, played(a, sim.tick)]]);
    const g = guestAction(sim.tick);
    if (g !== null) humans.set(1, g);
    const x = decideTick(sim, cast, humans, brain, shadeBrain);
    sim.step(x.lighters, x.shades, x.thief, x.merchant);
  }
  return sim.stateHash();
}

describe("seats that change during a night", () => {
  it("a guest who leaves is replaced by the brain, and the host's night follows the one-player rules", () => {
    const r = room2(21);
    let stallsAtLeave = -1;
    let leftAt = -1;
    for (let i = 0; i < 200000 && !r.host.done; i++) {
      if (leftAt < 0 && r.host.tick >= 300) {
        leftAt = r.host.tick;
        r.net.disconnect("B");
        r.peers.pop();
        expect(r.host.release(1, "left")).toBe(true);
        stallsAtLeave = r.host.stats.stalls;
      }
      r.step();
    }
    expect(r.host.done).toBe(true);
    // The host never waited once the guest was gone.
    expect(r.host.stats.stalls).toBe(stallsAtLeave);
    // The brain took over within the inputs the guest had already sent, and kept the seat to dawn.
    const first = r.rec.ticks[0];
    expect(first).toBeGreaterThanOrEqual(leftAt);
    expect(first).toBeLessThanOrEqual(leftAt + r.room.delay);
    expect(r.rec.ticks).toEqual(Array.from({ length: SPEC.ticks_per_night - first }, (_, k) => first + k));
    expect([...r.host.seated.keys()]).toEqual([0]);
    // Identical to the one-player rules with the guest's inputs before the takeover.
    expect(r.host.sim.stateHash()).toBe(reference(21, r.a, (t) => (t < first ? played(r.b, t) : null)));
  });

  it("a guest whose inputs stop arriving is dropped after dropAfterMs, told so, and stays in step", () => {
    const r = room2(977);
    let cut = -1;
    r.net.tamper = (m, from) => (from === "B" && m.k === "in" && cut >= 0 ? null : m);
    const changes: string[] = [];
    r.guest.onSeat = (c) => changes.push(`${c.slot}:${c.peer}:${c.why}`);
    let stallBefore = 0;
    for (let i = 0; i < 200000 && !(r.host.done && r.guest.done); i++) {
      if (cut < 0 && r.host.tick >= 200) {
        cut = r.host.tick;
        stallBefore = r.host.stats.stallMs;
      }
      r.step();
    }
    expect(r.host.done && r.guest.done).toBe(true);
    expect(changes).toEqual(["1:null:timeout"]);
    expect(r.guest.dropped).toBe(true);
    expect(r.guest.playing).toBe(false);
    // The host waited for the drop limit (to within a frame), not longer.
    const waited = r.host.stats.stallMs - stallBefore;
    expect(waited).toBeGreaterThanOrEqual(DEFAULT_DROP_AFTER_MS);
    expect(waited).toBeLessThanOrEqual(DEFAULT_DROP_AFTER_MS + 2 * FRAME_MS);
    // The dropped guest still watches the same night.
    expect(r.guest.desync).toBeNull();
    expect(r.host.desync).toBeNull();
    expect(r.guest.sim.stateHash()).toBe(r.host.sim.stateHash());
    expect(r.guest.stats.lastCheck).toBe(SPEC.ticks_per_night);
  });

  it("a player joining mid-night replays the log, is checked by hash, and plays from the tick the host named", () => {
    const r = room2(4711);
    let joiner: LockstepPeer | null = null;
    let at = -1;
    const c = script(99);
    const mine = new Map<number, number>();
    let hostChecksAtJoin = 0;
    let stallsAtJoin = 0;
    let bLeft = false;
    for (let i = 0; i < 200000 && !(r.host.done && (joiner as LockstepPeer | null)?.done); i++) {
      if (!bLeft && r.host.tick >= 150) {
        bLeft = true;
        r.net.disconnect("B");
        r.peers.pop();
        r.host.release(1, "left");
      }
      if (!joiner && r.host.tick >= 420) {
        const ep = r.net.endpoint("C");
        hostChecksAtJoin = r.host.stats.checksOk;
        stallsAtJoin = r.host.stats.stalls;
        at = r.host.seat(1, "C", (t) => {
          joiner = new LockstepPeer({ room: { ...r.room, seats: { A: 0, C: 1 } }, transport: ep, joinAt: t });
          joiner.sample = (sim) => {
            const a = c[sim.tick];
            mine.set(sim.tick + r.room.delay, a);
            return a;
          };
          joiner.start();
          r.peers.push(joiner);
        });
      }
      r.step();
    }
    r.net.advance(1000); // deliver the last hashes still in flight at dawn
    const j = joiner as LockstepPeer | null;
    expect(j).not.toBeNull();
    expect(at).toBe(420 + r.room.delay + 10);
    expect(j!.done && r.host.done).toBe(true);
    expect(j!.desync).toBeNull();
    expect(r.host.desync).toBeNull();
    expect(j!.sim.stateHash()).toBe(r.host.sim.stateHash());
    // The host compared the joiner's hashes from tick 0 on: its replay was checked, not trusted.
    expect(r.host.stats.checksOk - hostChecksAtJoin).toBeGreaterThanOrEqual(SPEC.ticks_per_night / 25 + 1);
    // From `at` on, lighter 1 did exactly what the joiner chose; before it, the brain played.
    expect(mine.size).toBe(SPEC.ticks_per_night - at);
    for (const f of r.frames.filter((f) => f.tick >= at)) expect(f.lighters[1]).toBe(mine.get(f.tick));
    expect(r.rec.ticks.filter((t) => t >= at)).toEqual([]);
    expect(r.rec.ticks.includes(at - 1)).toBe(true);
    // The margin covered the join: the host never waited for the new player.
    expect(r.host.stats.stalls).toBe(stallsAtJoin);
  });

  it("the lobby seats a player who joins mid-night, and refuses when full or after dawn", () => {
    const net = new LoopbackNet<Wire>(30, 0, 5);
    const hostLink = net.endpoint("A");
    const hostLobby = new HostLobby(hostLink);
    const hostLs = lockstepTransport(hostLink);
    const seen: Record<string, LobbyMsg[]> = {};
    const guest = (id: string) => {
      const link = net.endpoint(id);
      const lobby = new GuestLobby(link);
      seen[id] = [];
      link.onMessage((m) => {
        if ("v" in m) seen[id].push(m);
      });
      return { link, lobby };
    };
    const b = guest("B");
    b.lobby.hello();
    net.advance(100);
    const room = hostLobby.start(4711, { lighter1: "person", shades: "test" });
    const night = new LockstepPeer({ room, transport: hostLs });
    hostLobby.attach(night);
    night.start();
    net.advance(100);
    expect(b.lobby.started?.at).toBe(0);
    // A third browser while both seats are taken.
    const c = guest("C");
    c.lobby.hello();
    net.advance(100);
    expect(c.lobby.refused).toBe("full");
    // B leaves: its seat goes to the bot, and C's next hello is seated from a later tick.
    net.disconnect("B");
    expect([...night.seated.keys()]).toEqual([0]);
    for (let k = 0; k < 30; k++) night.update(200);
    c.lobby.hello();
    net.advance(100);
    expect(c.lobby.refused).toBeNull();
    expect(c.lobby.started?.room.seats).toEqual({ A: 0, C: 1 });
    expect(c.lobby.started?.at).toBe(night.tick + room.delay + 10);
    expect(night.seated.get(1)).toBe("C");
    // After dawn nobody is seated.
    const d = guest("D");
    night.release(1, "left");
    while (!night.done) night.update(200);
    d.lobby.hello();
    net.advance(100);
    expect(d.lobby.refused).toBe("started");
  });
});
