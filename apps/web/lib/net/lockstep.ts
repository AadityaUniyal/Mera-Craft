/**
 * Lockstep for rooms of 2–4 players (Phase 7.1: the core, tested offline).
 *
 * Every peer runs its own copy of sim v2. Only actions travel, never state:
 *
 * - Each person's input is scheduled `delay` ticks ahead: when a peer runs tick t it samples its
 *   player's action and sends it for tick t + delay (the input-delay queue). The first `delay`
 *   ticks are sent at start (the opening).
 * - The host is the authority for the tick. It waits until it holds every seated player's input
 *   for tick t, decides every other unit's action with the same code as one-player /play
 *   (decideTick: Tallow, the Shades, the thief, the merchant), and broadcasts the whole action
 *   vector as a frame. So the trained brains run on the host only: a client never runs a forward
 *   pass, and two browsers whose Math.exp differ in the last bit cannot disagree about a Shade.
 * - A client applies frames in order. It never decides anything.
 * - Every HASH_EVERY ticks (and at tick 0 and at dawn) each peer broadcasts sim.stateHash(); every
 *   peer compares the hashes it receives with its own. A mismatch is a desync: the peer stops
 *   advancing and reports the first check tick that differed.
 *
 * Timing: the host can run tick t once the slowest player's input for it has arrived, which takes
 * one round trip after that player ran tick t - delay. So the host never waits while the round trip
 * stays under delay × TICK_MS (400 ms with the default delay of 2 at 5 Hz); beyond that it stalls
 * rather than guess. Hitstop is not applied here: a pause on one peer only would hold the room.
 *
 * Kept free of UI code. The transport is an interface so 7.2 can put WebRTC under it; the tests and
 * the /lab/lockstep demo use LoopbackNet (lib/net/loopback.ts), two peers in one tab.
 */

import { Cast } from "../sim2/brains";
import { ACT_STAY, SPEC, type Sim, type SimEvent } from "../sim2/sim";
import { SCRIPTED_BRAIN, SCRIPTED_SHADES, decideTick, type AgentBrain, type ShadeBrain } from "../game/agents";
import { newPlaySim, type Mode } from "../game/play";

export const TICK_MS = 1000 / SPEC.tick_hz;
/** Ticks between hash checks. */
export const HASH_EVERY = 25;
/** Default input delay in ticks. */
export const DEFAULT_DELAY = 2;
/** A peer that fell behind runs at most this many ticks in one update. */
const MAX_CATCHUP_TICKS = 5;

/** Every unit's action for one tick, as the host decided it. */
export interface Frame {
  tick: number;
  lighters: number[];
  shades: number[];
  thief: number;
  merchant: number;
}

export type Msg =
  | { k: "in"; slot: number; tick: number; a: number }
  | { k: "fr"; f: Frame }
  | { k: "h"; tick: number; h: number };

export interface Transport<M = Msg> {
  readonly id: string;
  /** To one peer, or to every other peer when `to` is omitted. */
  send(msg: M, to?: string): void;
  /** Adds a listener. Messages come from other peers and must be checked before use. */
  onMessage(fn: (msg: M, from: string) => void): void;
}

const isTick = (t: unknown): t is number => Number.isInteger(t) && (t as number) >= 0 && (t as number) <= SPEC.ticks_per_night;
const isAction = (a: unknown): a is number => Number.isInteger(a) && (a as number) >= 0 && (a as number) < 16;
const isActions = (a: unknown, max: number): a is number[] => Array.isArray(a) && a.length <= max && a.every(isAction);

/** True for a well-formed lockstep message. Anything from the network goes through this first. */
export function isMsg(m: unknown): m is Msg {
  if (typeof m !== "object" || m === null) return false;
  const x = m as Record<string, unknown>;
  switch (x.k) {
    case "in":
      return Number.isInteger(x.slot) && isTick(x.tick) && isAction(x.a);
    case "fr": {
      const f = x.f as Record<string, unknown> | null;
      return (
        typeof f === "object" && f !== null && isTick(f.tick) && isActions(f.lighters, 8) && isActions(f.shades, 64) && isAction(f.thief) && isAction(f.merchant)
      );
    }
    case "h":
      return isTick(x.tick) && Number.isInteger(x.h) && (x.h as number) >= 0 && (x.h as number) <= 0xffffffff;
    default:
      return false;
  }
}

/** Who sits in which lighter. Every peer must be built with the same room. */
export interface Room {
  seed: number;
  mode: Mode;
  host: string;
  /** Peer id -> lighter index, for each person in the room. */
  seats: Readonly<Record<string, number>>;
  /** Input delay in ticks, at least 1. */
  delay: number;
}

export interface Desync {
  /** The check tick whose hashes differed. */
  tick: number;
  local: number;
  remote: number;
  peer: string;
}

export interface LockstepStats {
  /**
   * Wall-clock milliseconds a tick was overdue because its inputs (host) or its frame (client) had
   * not arrived. A client counts from its first frame, so this is the host's jitter as it sees it.
   */
  stallMs: number;
  /** Separate waits counted in stallMs. */
  stalls: number;
  /** Hash checks that matched another peer. */
  checksOk: number;
  /** The last check tick compared with another peer, or -1. */
  lastCheck: number;
  /** Messages the host dropped: malformed, or an input for a tick already run, a duplicate, or from a peer not in that seat. */
  rejected: number;
}

export interface PeerOptions {
  room: Room;
  transport: Transport;
  /** Host only: lighter 1 when nobody sits there, and the Shades. Default: the scripted cast. */
  brain?: AgentBrain;
  /** Host only. Build it for this room's seed (it owns the night's random stream). */
  shadeBrain?: ShadeBrain;
  /** This peer's player's actions for ticks 0 .. delay-1. Default: stay. */
  opening?: readonly number[];
  /**
   * Milliseconds per tick. Default TICK_MS (5 Hz, the rate the sim was designed and the brains
   * trained at). Only the latency measurement (lib/net/latency.test.ts) changes it.
   */
  tickMs?: number;
}

export class LockstepPeer {
  readonly room: Room;
  readonly sim: Sim;
  readonly id: string;
  readonly isHost: boolean;
  /** The lighter this peer's player controls, or -1 for a spectator. */
  readonly slot: number;
  /** Called while running tick `sim.tick` to pick this peer's player's action for tick sim.tick + delay. */
  sample: (sim: Sim) => number = () => ACT_STAY;
  /** Called just before every tick, while the sim still holds the previous state. */
  onBeforeTick: (() => void) | null = null;
  /** Called after every tick with the frame that ran and the sim's events. */
  onTick: ((frame: Frame, events: readonly SimEvent[]) => void) | null = null;
  onDesync: ((d: Desync) => void) | null = null;
  readonly stats: LockstepStats = { stallMs: 0, stalls: 0, checksOk: 0, lastCheck: -1, rejected: 0 };
  desync: Desync | null = null;
  paused = false;
  readonly tickMs: number;
  /** This peer's own player's actions it has scheduled and not yet run: tick -> action. */
  readonly ownInputs = new Map<number, number>();

  private readonly transport: Transport;
  private readonly opening: readonly number[];
  private started = false;
  private clockStarted = false;
  private acc = 0;
  private waiting = false;
  /** Client: frames received and not yet run. */
  private readonly frames = new Map<number, Frame>();
  /** Host: tick -> lighter -> action. */
  private readonly inputs = new Map<number, Map<number, number>>();
  /** This peer's hash at each check tick it has passed. */
  private readonly hashes = new Map<number, number>();
  /** Other peers' hashes for check ticks this peer has not reached yet. */
  private readonly early = new Map<number, { peer: string; h: number }[]>();
  /** Host: lighter index -> peer id. */
  private readonly owners = new Map<number, string>();
  private readonly cast: Cast | null = null;
  private readonly brain: AgentBrain;
  private readonly shadeBrain: ShadeBrain;

  constructor(opts: PeerOptions) {
    const { room, transport } = opts;
    if (!Number.isInteger(room.delay) || room.delay < 1) throw new Error("lockstep: delay must be a whole number of ticks, at least 1");
    this.room = room;
    this.transport = transport;
    this.id = transport.id;
    this.isHost = room.host === this.id;
    this.slot = room.seats[this.id] ?? -1;
    this.sim = newPlaySim(room.seed, room.mode);
    for (const [peer, slot] of Object.entries(room.seats)) {
      if (slot < 0 || slot >= this.sim.lighters.length) throw new Error(`lockstep: seat ${slot} is not a lighter`);
      if (this.owners.has(slot)) throw new Error(`lockstep: two players in seat ${slot}`);
      this.owners.set(slot, peer);
    }
    this.tickMs = opts.tickMs ?? TICK_MS;
    this.opening = opts.opening ?? [];
    if (this.opening.length > room.delay) throw new Error("lockstep: opening longer than the delay");
    this.brain = opts.brain ?? SCRIPTED_BRAIN;
    this.shadeBrain = opts.shadeBrain ?? SCRIPTED_SHADES;
    if (this.isHost) this.cast = new Cast(this.sim, room.seed);
    transport.onMessage((msg, from) => {
      if (isMsg(msg)) this.receive(msg, from);
      else if (this.isHost) this.stats.rejected++;
    });
  }

  get tick(): number {
    return this.sim.tick;
  }

  /** Milliseconds the next tick has been overdue while its inputs or frame are missing; 0 when not waiting. */
  get overdueMs(): number {
    return this.waiting ? Math.max(0, this.acc - this.tickMs) : 0;
  }

  /** How far (0..1) this peer is towards its next tick; 1 while it waits, so the picture holds. */
  get alpha(): number {
    return this.sim.done ? 1 : Math.min(1, this.acc / this.tickMs);
  }

  get done(): boolean {
    return this.sim.done;
  }

  /** Ticks this peer could run right now without waiting. */
  get buffered(): number {
    let n = 0;
    while (this.readyAt(this.sim.tick + n)) n++;
    return n;
  }

  /** Send the opening inputs and the tick-0 hash (it catches a peer built with another seed). */
  start(): void {
    if (this.started) return;
    this.started = true;
    if (this.slot >= 0) for (let t = 0; t < this.room.delay; t++) this.submit(t, this.opening[t] ?? ACT_STAY);
    this.check();
  }

  /** Call once per animation frame with the milliseconds since the last call. */
  update(dtMs: number): void {
    if (!this.started || this.paused || this.desync || this.sim.done) return;
    // A client's clock starts when the host's first frame arrives, so it trails the host by the
    // one-way latency and a wait below means a late frame (jitter), not the steady latency.
    if (!this.isHost && !this.clockStarted) {
      if (!this.frames.has(this.sim.tick)) return;
      this.clockStarted = true;
      this.acc = this.tickMs;
      dtMs = 0;
    }
    this.acc = Math.min(this.acc + dtMs, this.tickMs * MAX_CATCHUP_TICKS);
    let ran = 0;
    while (this.acc >= this.tickMs && ran < MAX_CATCHUP_TICKS && !this.desync && !this.sim.done) {
      if (!this.readyAt(this.sim.tick)) {
        if (!this.waiting) this.stats.stalls++;
        this.waiting = true;
        // Only the part of this frame after the tick fell due.
        this.stats.stallMs += Math.min(dtMs, this.acc - this.tickMs);
        return;
      }
      this.waiting = false;
      this.acc -= this.tickMs;
      this.advance();
      ran++;
    }
  }

  private readyAt(t: number): boolean {
    if (!this.isHost) return this.frames.has(t);
    const got = this.inputs.get(t);
    for (const slot of this.owners.keys()) if (!got?.has(slot)) return false;
    return true;
  }

  private advance(): void {
    const t = this.sim.tick;
    this.ownInputs.delete(t);
    if (this.slot >= 0 && t + this.room.delay < SPEC.ticks_per_night) this.submit(t + this.room.delay, this.sample(this.sim));
    let frame: Frame;
    if (this.isHost) {
      const a = decideTick(this.sim, this.cast!, this.inputs.get(t)!, this.brain, this.shadeBrain);
      frame = { tick: t, lighters: a.lighters, shades: a.shades, thief: a.thief, merchant: a.merchant };
      this.inputs.delete(t);
      this.transport.send({ k: "fr", f: frame });
    } else {
      frame = this.frames.get(t)!;
      this.frames.delete(t);
    }
    this.onBeforeTick?.();
    const res = this.sim.step(frame.lighters, frame.shades, frame.thief, frame.merchant);
    this.onTick?.(frame, res.events);
    if (this.sim.tick % HASH_EVERY === 0 || this.sim.done) this.check();
  }

  /** Schedule this peer's player's action for tick t. */
  private submit(t: number, a: number): void {
    this.ownInputs.set(t, a);
    if (this.isHost) this.acceptInput(this.slot, t, a, this.id);
    else this.transport.send({ k: "in", slot: this.slot, tick: t, a }, this.room.host);
  }

  private acceptInput(slot: number, t: number, a: number, from: string): void {
    const ok = this.owners.get(slot) === from && Number.isInteger(t) && t >= this.sim.tick && Number.isInteger(a) && a >= 0 && a < SPEC.lighter_actions.length;
    let got = this.inputs.get(t);
    if (!ok || got?.has(slot)) {
      this.stats.rejected++;
      return;
    }
    if (!got) this.inputs.set(t, (got = new Map()));
    got.set(slot, a);
  }

  private check(): void {
    const t = this.sim.tick;
    const h = this.sim.stateHash();
    this.hashes.set(t, h);
    this.transport.send({ k: "h", tick: t, h });
    for (const r of this.early.get(t) ?? []) this.compare(t, r.peer, r.h);
    this.early.delete(t);
  }

  private compare(t: number, peer: string, remote: number): void {
    if (this.desync) return;
    const local = this.hashes.get(t)!;
    if (local === remote) {
      this.stats.checksOk++;
      this.stats.lastCheck = Math.max(this.stats.lastCheck, t);
      return;
    }
    this.desync = { tick: t, local, remote, peer };
    this.onDesync?.(this.desync);
  }

  private receive(msg: Msg, from: string): void {
    switch (msg.k) {
      case "in":
        if (this.isHost) this.acceptInput(msg.slot, msg.tick, msg.a, from);
        break;
      case "fr":
        if (!this.isHost && from === this.room.host && msg.f.tick >= this.sim.tick) this.frames.set(msg.f.tick, msg.f);
        break;
      case "h":
        if (this.hashes.has(msg.tick)) this.compare(msg.tick, from, msg.h);
        else {
          const list = this.early.get(msg.tick) ?? [];
          list.push({ peer: from, h: msg.h });
          this.early.set(msg.tick, list);
        }
        break;
    }
  }
}
