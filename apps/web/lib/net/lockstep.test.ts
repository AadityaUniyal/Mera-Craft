/**
 * Lockstep, offline: two peers in one tab over a simulated network with latency and jitter.
 *
 * - Two people (the golden Keeper and the golden Tallow actions, replayed as inputs through the
 *   delay queue) reproduce Python's per-tick state hash on both peers.
 * - With the brains on the host, both peers match a one-player GameSession fed the same inputs.
 * - An injected fault (a changed score, a tampered frame) is caught at the next hash check, on
 *   both peers; a seat taken by the wrong peer is refused; a mismatched room fails at tick 0.
 * - The host never waits while the round trip stays under delay × tick, and stalls without
 *   desyncing when it does not.
 */

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { loadPolicy } from "../policy/net";
import { Rng } from "../sim/sim";
import { MANIFEST_BRAINS, netBrain, netShadeBrain, type AgentBrain, type ShadeBrain } from "../game/agents";
import { GameSession, type Mode } from "../game/session";
import { ACT_STAY, SPEC } from "../sim2/sim";
import { HASH_EVERY, LockstepPeer, TICK_MS, type Room } from "./lockstep";
import { LoopbackNet } from "./loopback";

const MODELS = resolve(__dirname, "../../public/models");
const load = (character: string) => {
  const entry = MANIFEST_BRAINS.find((b) => b.character === character)!;
  return { entry, net: loadPolicy(JSON.parse(readFileSync(resolve(MODELS, entry.file), "utf-8"))) };
};
const tallow = load("tallow");
const shades = load("shades");
const golden = JSON.parse(readFileSync(resolve(__dirname, "../../../../shared/golden/v2/play_shades.json"), "utf-8")) as {
  nights: { seed: number; mode: string; human: string; agent: string; hashes: number[] }[];
};

const FRAME_MS = 16.7;
const actions = (s: string) => s.split("").map(Number);
/** A repeatable stream of lighter actions, standing in for a person at the keyboard. */
const randomScript = (seed: number, n: number) => {
  const r = new Rng(seed);
  return Array.from({ length: n }, () => r.int(SPEC.lighter_actions.length));
};

interface Setup {
  seed: number;
  mode: Mode;
  delay: number;
  latency: number;
  jitter: number;
  /** Peer id -> lighter, and that person's action for every tick. */
  players: Record<string, { slot: number; script: number[] }>;
  spectators?: string[];
  brain?: () => AgentBrain;
  shadeBrain?: () => ShadeBrain;
  /** Change a client's room (to test a mismatch). */
  clientRoom?: (r: Room) => Room;
  setup?: (peers: Record<string, LockstepPeer>, net: LoopbackNet) => void;
}

function play(s: Setup) {
  const net = new LoopbackNet(s.latency, s.jitter, s.seed + 1);
  const seats: Record<string, number> = {};
  for (const [id, p] of Object.entries(s.players)) seats[id] = p.slot;
  const room: Room = { seed: s.seed, mode: s.mode, host: "host", seats, delay: s.delay };
  const ids = ["host", ...Object.keys(s.players).filter((id) => id !== "host"), ...(s.spectators ?? [])];
  const peers: Record<string, LockstepPeer> = {};
  const hashes: Record<string, number[]> = {};
  for (const id of ids) {
    const isHost = id === "host";
    const script = s.players[id]?.script;
    const p = new LockstepPeer({
      room: isHost || !s.clientRoom ? room : s.clientRoom(room),
      transport: net.endpoint(id),
      brain: isHost ? s.brain?.() : undefined,
      shadeBrain: isHost ? s.shadeBrain?.() : undefined,
      opening: script?.slice(0, s.delay),
    });
    if (script) p.sample = (sim) => script[sim.tick + s.delay] ?? ACT_STAY;
    hashes[id] = [];
    p.onTick = () => hashes[id].push(p.sim.stateHash());
    peers[id] = p;
  }
  s.setup?.(peers, net);
  for (const id of ids) peers[id].start();
  const all = Object.values(peers);
  for (let frame = 0; frame < 40000; frame++) {
    net.advance(FRAME_MS);
    for (const p of all) p.update(FRAME_MS);
    if (all.every((p) => p.done) || all.some((p) => p.desync)) break;
  }
  // Let the last hashes arrive.
  net.advance(5000);
  return { peers, hashes, net };
}

/** One-player GameSession fed each tick's effective human action: the reference. */
function reference(seed: number, mode: Mode, script: number[], brain?: AgentBrain, shadeBrain?: ShadeBrain) {
  const g = new GameSession(seed, mode, brain, shadeBrain);
  const out: number[] = [];
  while (!g.done) {
    g.tick(script[g.sim.tick] ?? ACT_STAY);
    out.push(g.sim.stateHash());
  }
  return out;
}

const firstDiff = (a: number[], b: number[]) => a.findIndex((h, i) => h !== b[i]);
/** The check tick at or after sim tick `t` (sim.tick after the step that ran tick index i is i + 1). */
const nextCheck = (afterStep: number, last: number) => Math.min(Math.ceil(afterStep / HASH_EVERY) * HASH_EVERY, last);

describe("lockstep: two people over the network match Python", () => {
  for (const seed of [21, 4711]) {
    it(`seed ${seed}: the golden Keeper and Tallow actions, sent as inputs, give Python's hash on every tick`, () => {
      const n = golden.nights.find((g) => g.seed === seed && g.mode === "race")!;
      const { peers, hashes } = play({
        seed,
        mode: "race",
        delay: 2,
        latency: 60,
        jitter: 80,
        players: { host: { slot: 0, script: actions(n.human) }, guest: { slot: 1, script: actions(n.agent) } },
        shadeBrain: () => netShadeBrain(shades.entry, shades.net, seed, "Shades"),
      });
      for (const id of ["host", "guest"]) {
        expect(peers[id].desync).toBeNull();
        expect(peers[id].done).toBe(true);
        expect(hashes[id]).toEqual(n.hashes);
      }
      // Tick 0, every 25 ticks, and dawn.
      const checks = 1 + Math.floor(n.hashes.length / HASH_EVERY) + (n.hashes.length % HASH_EVERY ? 1 : 0);
      expect(peers.host.stats.checksOk).toBe(checks);
      expect(peers.guest.stats.checksOk).toBe(checks);
      // Round trip 120–280 ms, under 2 × 200 ms, and the opening lands before tick 0 is due: no wait.
      expect(peers.host.stats.stalls).toBe(0);
      // The guest trails the host by the latency; a frame is late at most by the jitter and one frame.
      expect(peers.guest.stats.stallMs).toBeLessThanOrEqual(peers.guest.stats.stalls * (80 + FRAME_MS));
    });
  }
});

describe("lockstep: the brains run on the host only", () => {
  const cases: { seed: number; mode: Mode }[] = [
    { seed: 21, mode: "race" },
    { seed: 977, mode: "race" },
    { seed: 4711, mode: "coop" },
  ];
  for (const { seed, mode } of cases) {
    it(`${mode} seed ${seed}: a player and a spectator match one-player /play with Tallow and the trained Shades`, () => {
      const script = randomScript(seed * 31 + 7, 2000);
      const brain = () => netBrain(tallow.entry, tallow.net, "Tallow");
      const shadeBrain = () => netShadeBrain(shades.entry, shades.net, seed, "Shades");
      const { peers, hashes } = play({
        seed,
        mode,
        delay: 3,
        latency: 30,
        jitter: 120,
        players: { host: { slot: 0, script } },
        spectators: ["watcher"],
        brain,
        shadeBrain,
      });
      const ref = reference(seed, mode, script, brain(), shadeBrain());
      expect(hashes.host).toEqual(ref);
      expect(hashes.watcher).toEqual(ref);
      expect(peers.watcher.desync).toBeNull();
      expect(peers.host.desync).toBeNull();
    });
  }
});

describe("lockstep: an injected fault is caught", () => {
  const seed = 21;
  const n = golden.nights.find((g) => g.seed === seed && g.mode === "race")!;
  const base = {
    seed,
    mode: "race" as Mode,
    delay: 2,
    latency: 50,
    jitter: 60,
    players: { host: { slot: 0, script: actions(n.human) }, guest: { slot: 1, script: actions(n.agent) } },
    shadeBrain: () => netShadeBrain(shades.entry, shades.net, seed, "Shades"),
  };

  for (const faultTick of [60, 75, 199]) {
    it(`a score changed on one peer after tick ${faultTick} is caught at the next check, by both peers`, () => {
      const { peers, hashes } = play({
        ...base,
        setup: (p) => {
          const guest = p.guest;
          const prev = guest.onTick;
          guest.onTick = (f, ev) => {
            if (f.tick === faultTick) guest.sim.lighters[0].score += 1;
            prev?.(f, ev);
          };
        },
      });
      const diverged = firstDiff(hashes.guest, n.hashes);
      expect(diverged).toBe(faultTick);
      const expected = nextCheck(faultTick + 1, n.hashes.length);
      expect(peers.host.desync?.tick).toBe(expected);
      expect(peers.guest.desync?.tick).toBe(expected);
      expect(peers.host.desync?.peer).toBe("guest");
      expect(peers.guest.desync?.peer).toBe("host");
      // Every earlier check matched, and the night stopped instead of running on apart.
      expect(peers.host.stats.lastCheck).toBe(expected - HASH_EVERY);
      expect(peers.host.done).toBe(false);
    });
  }

  it("a frame changed in flight (a peer applying the wrong action) is caught at the next check", () => {
    let tampered = -1;
    const { peers, hashes } = play({
      ...base,
      setup: (_p, net) => {
        net.tamper = (msg, _from, to) => {
          // The first frame from tick 130 on where the Keeper moves: deliver "stay" to the guest instead.
          if (tampered < 0 && to === "guest" && msg.k === "fr" && msg.f.tick >= 130 && msg.f.lighters[0] >= 1 && msg.f.lighters[0] <= 4) {
            tampered = msg.f.tick;
            return { k: "fr", f: { ...msg.f, lighters: [ACT_STAY, ...msg.f.lighters.slice(1)] } };
          }
          return msg;
        };
      },
    });
    expect(tampered).toBeGreaterThanOrEqual(130);
    const diverged = firstDiff(hashes.guest, hashes.host);
    expect(diverged).toBe(tampered);
    const expected = nextCheck(tampered + 1, n.hashes.length);
    expect(peers.guest.desync?.tick).toBe(expected);
    expect(peers.host.desync?.tick).toBe(expected);
  });

  it("a room built with another seed fails at the tick-0 check", () => {
    const { peers } = play({ ...base, clientRoom: (r) => ({ ...r, seed: r.seed + 1 }) });
    expect(peers.host.desync?.tick).toBe(0);
    expect(peers.guest.desync?.tick).toBe(0);
    expect(peers.host.tick).toBe(0);
  });
});

describe("lockstep: the host enforces seats", () => {
  it("inputs for someone else's seat, or for a tick already run, are refused and change nothing", () => {
    const seed = 21;
    const n = golden.nights.find((g) => g.seed === seed && g.mode === "race")!;
    let sent = 0;
    const { peers, hashes } = play({
      seed,
      mode: "race",
      delay: 2,
      latency: 40,
      jitter: 0,
      players: { host: { slot: 0, script: actions(n.human) }, guest: { slot: 1, script: actions(n.agent) } },
      shadeBrain: () => netShadeBrain(shades.entry, shades.net, seed, "Shades"),
      setup: (p) => {
        const guest = p.guest;
        const prev = guest.onTick;
        // Each tick the guest also claims the host's seat, and re-sends an old tick of its own.
        const raw = (guest as unknown as { transport: { send: (m: unknown, to?: string) => void } }).transport;
        guest.onTick = (f, ev) => {
          raw.send({ k: "in", slot: 0, tick: f.tick + 3, a: 1 }, "host");
          raw.send({ k: "in", slot: 1, tick: 0, a: 2 }, "host");
          sent += 2;
          prev?.(f, ev);
        };
      },
    });
    expect(hashes.host).toEqual(n.hashes);
    expect(hashes.guest).toEqual(n.hashes);
    expect(peers.host.stats.rejected).toBe(sent);
  });
});

describe("lockstep: input delay and round trip", () => {
  const seed = 977;
  const script = randomScript(5, 2000);
  const run = (latency: number) =>
    play({ seed, mode: "race", delay: 2, latency, jitter: 0, players: { host: { slot: 0, script }, guest: { slot: 1, script: randomScript(6, 2000) } } });

  it(`round trip 300 ms with delay 2 (${2 * TICK_MS} ms): the host never waits`, () => {
    const { peers } = run(150);
    expect(peers.host.desync).toBeNull();
    expect(peers.host.done).toBe(true);
    expect(peers.host.stats.stalls).toBe(0);
    // With no jitter the guest's clock, started by the first frame, never runs ahead of the frames.
    expect(peers.guest.stats.stalls).toBe(0);
  });

  it("round trip 500 ms with delay 2: the host stalls on most ticks but stays in step", () => {
    const { peers, hashes } = run(250);
    expect(peers.host.desync).toBeNull();
    expect(peers.guest.desync).toBeNull();
    expect(peers.host.done).toBe(true);
    expect(hashes.guest).toEqual(hashes.host);
    expect(peers.host.stats.stalls).toBeGreaterThan(hashes.host.length / 2);
  });
});
