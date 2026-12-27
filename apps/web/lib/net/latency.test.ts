/**
 * Felt latency in rooms (Phase 7.3): how long from a key press until this screen's own Keeper
 * visibly starts to move, at 5 Hz and 10 Hz, with and without own-Keeper prediction, for the host
 * and the guest, over the simulated network at several one-way latencies.
 *
 * Method: two NetSessions on one fake clock, drawn at 60 frames a second. The player under test
 * stands still, then at a random moment presses a direction it can walk; "felt latency" is the
 * time to the first frame where its drawn position has moved 0.05 cells. Presses while the Keeper
 * is stunned (caught by a Shade) are left out and counted. Both rates get the same 400 ms input
 * budget (2 ticks at 5 Hz, 4 at 10 Hz), so the host never waits at these latencies either way.
 *
 * 10 Hz here is the same sim stepped twice as often. Every rule is counted in ticks, so that is a
 * night twice as fast; keeping the game's speed at 10 Hz would mean halving every per-tick rate in
 * the spec and retraining both brains. The numbers show what that would buy.
 *
 * Writes eval/latency.json when LATENCY_OUT is set:
 *   LATENCY_OUT=../../eval/latency.json npx vitest run lib/net/latency
 */

import { writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { Rng } from "../sim/sim";
import { SPEC } from "../sim2/sim";
import { LoopbackNet } from "./loopback";
import { NetSession } from "./netSession";
import { lockstepTransport, type Wire } from "./room";
import type { Room } from "./lockstep";

const FRAME_MS = 1000 / 60;
const BUDGET_MS = 400;
const JITTER_MS = 20;
const TRIALS = 40;
const RATES = [5, 10] as const;
const ONE_WAY_MS = [25, 50, 100, 150];
const SEEDS = [977, 21, 4711];

function makeRoom(hz: number, predict: boolean, oneWay: number, seed: number) {
  let now = 0;
  const tickMs = 1000 / hz;
  const delay = Math.round(BUDGET_MS / tickMs);
  const net = new LoopbackNet<Wire>(oneWay, JITTER_MS, seed);
  const room: Room = { seed, mode: "race", host: "A", seats: { A: 0, B: 1 }, delay };
  const opts = { now: () => now, predict, tickMs };
  const host = new NetSession(room, lockstepTransport(net.endpoint("A")), opts);
  const guest = new NetSession(room, lockstepTransport(net.endpoint("B")), opts);
  host.start();
  guest.start();
  const frame = () => {
    now += FRAME_MS;
    net.advance(FRAME_MS);
    host.update();
    guest.update();
  };
  return { host, guest, frame, tickMs, delay };
}

const drawn = (s: NetSession) => {
  const v = s.lighterView(s.peer.slot);
  return { x: v.prev.x + (v.cur.x - v.prev.x) * v.alpha, y: v.prev.y + (v.cur.y - v.prev.y) * v.alpha };
};

/** A direction the player's Keeper can walk from where it will be when the press lands. */
function openDir(s: NetSession, r: Rng): number {
  const lt = s.sim.lighters[s.peer.slot];
  const dirs = [1, 2, 3, 4].filter((d) => s.sim.lmask[lt.y][lt.x][d - 1]);
  return dirs.length ? dirs[r.int(dirs.length)] : 1;
}

const q = (xs: number[], p: number) => {
  const a = [...xs].sort((x, y) => x - y);
  return a[Math.min(a.length - 1, Math.floor(p * (a.length - 1) + 0.5))];
};
const r1 = (x: number) => Math.round(x * 10) / 10;

interface Row {
  hz: number;
  tickMs: number;
  delayTicks: number;
  predict: boolean;
  role: "host" | "guest";
  oneWayMs: number;
  jitterMs: number;
  trials: number;
  nights: number;
  excludedStunned: number;
  feltMs: { min: number; median: number; p90: number; max: number };
}

function measure(hz: number, predict: boolean, role: "host" | "guest", oneWay: number): Row {
  const r = new Rng(hz * 1000 + oneWay * 10 + (predict ? 1 : 0) + (role === "host" ? 0 : 5));
  const felt: number[] = [];
  let excluded = 0;
  let nights = 0;
  let room = makeRoom(hz, predict, oneWay, SEEDS[0]);
  let s = role === "host" ? room.host : room.guest;
  for (let i = 0; i < 90; i++) room.frame();
  while (felt.length < TRIALS) {
    if (s.done || s.sim.tick > SPEC.ticks_per_night - 60) {
      // A night ran out: carry on in the next one.
      nights++;
      room = makeRoom(hz, predict, oneWay, SEEDS[nights % SEEDS.length]);
      s = role === "host" ? room.host : room.guest;
      for (let i = 0; i < 90; i++) room.frame();
    }
    // Stand still for a random while, so presses land at every point of a tick.
    const idle = 20 + r.int(40);
    for (let i = 0; i < idle; i++) room.frame();
    // Wait until everything this player sent has run, so the Keeper really is standing still.
    for (let i = 0; i < 200 && s.peer.ownInputs.size > room.delay; i++) room.frame();
    for (let i = 0; i < Math.ceil(((room.delay + 2) * room.tickMs) / FRAME_MS); i++) room.frame();
    const start = drawn(s);
    const dir = openDir(s, r);
    s.pressDir(dir);
    let f = 0;
    let stunned = s.sim.lighters[s.peer.slot].stun > 0;
    for (f = 1; f < 600; f++) {
      room.frame();
      if (s.sim.lighters[s.peer.slot].stun > 0) stunned = true;
      const p = drawn(s);
      if (Math.hypot(p.x - start.x, p.y - start.y) >= 0.05) break;
    }
    s.releaseDir(dir);
    if (stunned) excluded++;
    else felt.push(f * FRAME_MS);
  }
  return {
    hz,
    tickMs: room.tickMs,
    delayTicks: room.delay,
    predict,
    role,
    oneWayMs: oneWay,
    jitterMs: JITTER_MS,
    trials: felt.length,
    nights: nights + 1,
    excludedStunned: excluded,
    feltMs: { min: r1(Math.min(...felt)), median: r1(q(felt, 0.5)), p90: r1(q(felt, 0.9)), max: r1(Math.max(...felt)) },
  };
}

/** A whole night of two random walkers with prediction on: how often the drawn Keeper had to be corrected. */
interface Corr {
  checked: number;
  wrong: number;
  wrongRate: number;
  meanCells: number;
}

function corrections(hz: number, oneWay: number): { hz: number; oneWayMs: number; ticks: number; host: Corr; guest: Corr } {
  const room = makeRoom(hz, true, oneWay, 21);
  const r = new Rng(hz + oneWay);
  const held: Record<string, number> = {};
  for (let f = 0; f < 200000 && !(room.host.done && room.guest.done); f++) {
    if (f % 36 === 0)
      for (const [k, s] of Object.entries({ host: room.host, guest: room.guest })) {
        if (held[k]) s.releaseDir(held[k]);
        held[k] = r.int(5) === 0 ? 0 : 1 + r.int(4);
        if (held[k]) s.pressDir(held[k]);
      }
    room.frame();
  }
  const out: Record<string, Corr> = {};
  for (const [k, s] of Object.entries({ host: room.host, guest: room.guest })) {
    const p = s.prediction;
    out[k] = { checked: p.checked, wrong: p.wrong, wrongRate: Math.round((p.wrong / p.checked) * 1000) / 1000, meanCells: p.wrong ? r1(p.wrongCells / p.wrong) : 0 };
  }
  return { hz, oneWayMs: oneWay, ticks: room.host.sim.tick, host: out.host, guest: out.guest };
}

describe("felt latency, 5 Hz vs 10 Hz", () => {
  it("measures every condition and the results follow the timing model", { timeout: 600000 }, () => {
    const rows: Row[] = [];
    for (const hz of RATES)
      for (const predict of [false, true])
        for (const role of ["host", "guest"] as const) for (const oneWay of ONE_WAY_MS) rows.push(measure(hz, predict, role, oneWay));
    const corr = RATES.flatMap((hz) => [50, 150].map((ow) => corrections(hz, ow)));

    for (const row of rows) {
      expect(row.trials).toBe(TRIALS);
      if (row.predict) {
        // The drawn Keeper starts moving on the next frame or the one after.
        expect(row.feltMs.max).toBeLessThanOrEqual(2 * FRAME_MS + 0.1);
      } else {
        // Without prediction: at least the delay, at most delay + one tick + network + a frame or two.
        const extra = row.role === "guest" ? row.oneWayMs + row.jitterMs : 0;
        expect(row.feltMs.min).toBeGreaterThanOrEqual(row.delayTicks * row.tickMs - FRAME_MS);
        expect(row.feltMs.max).toBeLessThanOrEqual((row.delayTicks + 1) * row.tickMs + extra + 3 * FRAME_MS);
      }
    }
    for (const c of corr) for (const k of ["host", "guest"] as const) expect(c[k].checked).toBeGreaterThan(SPEC.ticks_per_night / 2);

    if (process.env.LATENCY_OUT) {
      writeFileSync(
        process.env.LATENCY_OUT,
        JSON.stringify(
          {
            what: "Felt latency in rooms: key press to the first frame the own Keeper is drawn 0.05 cells away (Phase 7.3).",
            method:
              "apps/web/lib/net/latency.test.ts: two NetSessions on a fake clock at 60 frames/s over LoopbackNet (one-way latency plus uniform jitter), race nights on seeds 977/21/4711 in turn, scripted Shades. 40 presses per condition at random points of a tick; presses while stunned are excluded and counted. Same 400 ms input budget at both rates. 10 Hz is the same sim stepped twice as often, i.e. a night twice as fast.",
            budgetMs: BUDGET_MS,
            frameMs: r1(FRAME_MS),
            felt: rows,
            corrections: corr,
          },
          null,
          2,
        ) + "\n",
      );
    }
  });
});
