/**
 * Rooms (Phase 7.2): codes, and the lobby handshake that comes before a lockstep night.
 *
 * The person who creates a room is its host. Guests send `hello`; the host gives each one the next
 * free seat (a lighter) and broadcasts the seating as `lobby` whenever it changes. When the host
 * starts, it broadcasts `start` with the Room every peer builds its LockstepPeer from, so all peers
 * share one seed, mode, seating and delay. After that the same link carries lockstep messages.
 *
 * During the night (Phase 7.4) the host keeps answering: a `hello` from someone while a seat is free
 * (its player left, or was dropped for sending nothing) gets `join`, the room plus the tick they
 * start playing, and then the night so far (lib/net/lockstep.ts, LockstepPeer.seat). A peer that
 * leaves during the night loses its seat to the bot.
 *
 * Everything that arrives is checked (isLobbyMsg, isMsg) before use: a peer can send anything.
 * Kept free of UI and WebRTC code; the tests run it over LoopbackNet, the game over Trystero.
 */

import { SPEC } from "../sim2/sim";
import type { Mode } from "../game/play";
import { DEFAULT_DELAY, isMsg, type LockstepPeer, type Msg, type Room, type Transport } from "./lockstep";

/** Bumped whenever the wire format or the rules change, so mismatched builds refuse each other. */
export const PROTOCOL = 2;
/** Seats in a room. Two for now: /play's district has two lighters (see docs/NETCODE.md). */
export const MAX_PLAYERS = 2;
/** No 0/O, 1/I/L or 5/S: easy to read out loud and to type. */
export const CODE_ALPHABET = "234679ABCDEFGHJKMNPQRTUVWXYZ";
export const CODE_LENGTH = 5;
/**
 * Lockstep messages kept while no peer listens. A rejoin can bring a whole night: up to 900 frames
 * in log batches plus the live frames and hashes sent meanwhile.
 */
const MAX_HELD = 2000;

/** A fresh room code. `rand` returns a number in [0, 1); pass crypto-backed randomness in the browser. */
export function newRoomCode(rand: () => number = Math.random): string {
  let out = "";
  for (let i = 0; i < CODE_LENGTH; i++) out += CODE_ALPHABET[Math.floor(rand() * CODE_ALPHABET.length) % CODE_ALPHABET.length];
  return out;
}

/** The code as typed, cleaned up (case, spaces, dashes), or null if it cannot be a room code. */
export function normalizeCode(typed: string): string | null {
  const code = typed.toUpperCase().replace(/[\s-]/g, "");
  if (code.length !== CODE_LENGTH) return null;
  for (const c of code) if (!CODE_ALPHABET.includes(c)) return null;
  return code;
}

/** Why a guest could not take a seat. "started": the night is under way and cannot seat them (or is over). */
export type Refusal = "full" | "started" | "version";

export interface Brains {
  lighter1: string;
  shades: string;
}

export type LobbyMsg =
  | { k: "hello"; v: number }
  | { k: "lobby"; v: number; mode: Mode; seats: Record<string, number> }
  | { k: "refuse"; v: number; why: Refusal }
  | { k: "start"; v: number; room: Room; brains: Brains }
  /** The night is under way: play it from tick `at` (replay the log the host sends next). */
  | { k: "join"; v: number; room: Room; brains: Brains; at: number };

export type Wire = Msg | LobbyMsg;

const isMode = (m: unknown): m is Mode => m === "race" || m === "coop";
const isSeats = (s: unknown): s is Record<string, number> =>
  typeof s === "object" &&
  s !== null &&
  !Array.isArray(s) &&
  Object.keys(s).length <= MAX_PLAYERS &&
  Object.values(s).every((v) => Number.isInteger(v) && v >= 0 && v < MAX_PLAYERS);
const isRoom = (r: unknown): r is Room => {
  if (typeof r !== "object" || r === null) return false;
  const x = r as Record<string, unknown>;
  return (
    Number.isInteger(x.seed) &&
    (x.seed as number) >= 0 &&
    isMode(x.mode) &&
    typeof x.host === "string" &&
    isSeats(x.seats) &&
    Number.isInteger(x.delay) &&
    (x.delay as number) >= 1 &&
    (x.delay as number) <= 10
  );
};

export function isLobbyMsg(m: unknown): m is LobbyMsg {
  if (typeof m !== "object" || m === null) return false;
  const x = m as Record<string, unknown>;
  if (!Number.isInteger(x.v)) return false;
  switch (x.k) {
    case "hello":
      return true;
    case "lobby":
      return isMode(x.mode) && isSeats(x.seats);
    case "refuse":
      return x.why === "full" || x.why === "started" || x.why === "version";
    case "start":
    case "join": {
      const b = x.brains as Record<string, unknown> | null;
      const at = x.k === "start" || (Number.isInteger(x.at) && (x.at as number) >= 0 && (x.at as number) <= SPEC.ticks_per_night);
      return at && isRoom(x.room) && typeof b === "object" && b !== null && typeof b.lighter1 === "string" && typeof b.shades === "string";
    }
    default:
      return false;
  }
}

/** A link to everyone in the room that also reports peers leaving. */
export interface RoomLink extends Transport<Wire> {
  onLeave(fn: (peer: string) => void): void;
}

/**
 * The lockstep messages on a room link, checked. Make it when the link opens: it keeps what arrives
 * while no LockstepPeer listens (before the first one attaches, and between a closed peer and the
 * one that replaces it when a player rejoins), so nothing sent in between is lost.
 */
export function lockstepTransport(link: RoomLink): Transport<Msg> {
  const held: [Msg, string][] = [];
  const listeners: ((m: Msg, from: string) => void)[] = [];
  link.onMessage((m, from) => {
    if (!isMsg(m)) return;
    if (listeners.length === 0) {
      if (held.length < MAX_HELD) held.push([m, from]);
    }
    else for (const fn of listeners) fn(m, from);
  });
  return {
    id: link.id,
    send: (m, to) => link.send(m, to),
    onMessage: (fn) => {
      listeners.push(fn);
      for (const [m, from] of held.splice(0)) fn(m, from);
      return () => {
        const i = listeners.indexOf(fn);
        if (i >= 0) listeners.splice(i, 1);
      };
    },
  };
}

/** The host's side of the lobby. */
export class HostLobby {
  readonly seats: Record<string, number>;
  mode: Mode = "race";
  started: Room | null = null;
  /** Called whenever the seating changes. */
  onChange: (() => void) | null = null;
  /** The night under way, once the page attaches it: seats change through it. */
  private night: LockstepPeer | null = null;
  private brains: Brains = { lighter1: "person", shades: "" };

  constructor(private readonly link: RoomLink) {
    this.seats = { [link.id]: 0 };
    link.onMessage((m, from) => {
      if (!isLobbyMsg(m) || m.k !== "hello") return;
      if (m.v !== PROTOCOL) return this.link.send({ k: "refuse", v: PROTOCOL, why: "version" }, from);
      if (this.started) return this.admit(from);
      if (!(from in this.seats)) {
        const free = this.freeSeat();
        if (free < 0) return this.link.send({ k: "refuse", v: PROTOCOL, why: "full" }, from);
        this.seats[from] = free;
      }
      this.broadcast();
    });
    link.onLeave((peer) => {
      if (peer === link.id) return;
      if (this.night) for (const [slot, p] of this.night.seated) if (p === peer) this.night.release(slot, "left");
      if (!(peer in this.seats)) return;
      delete this.seats[peer];
      if (this.started) this.onChange?.();
      else this.broadcast();
    });
  }

  /** Hand the lobby the host's LockstepPeer for the night, so it can seat players who join. */
  attach(night: LockstepPeer): void {
    this.night = night;
  }

  /** A hello during the night: seat the peer in a free lighter and send it the night so far. */
  private admit(from: string): void {
    const night = this.night;
    const room = this.started;
    if (!night || !room || night.done) return this.link.send({ k: "refuse", v: PROTOCOL, why: "started" }, from);
    // A seated peer saying hello again has lost its copy of the night (it reconnected): reseat it.
    for (const [slot, p] of night.seated) if (p === from) night.release(slot, "left");
    let free = -1;
    for (let s = 0; s < MAX_PLAYERS && free < 0; s++) if (!night.seated.has(s)) free = s;
    if (free < 0) return this.link.send({ k: "refuse", v: PROTOCOL, why: "full" }, from);
    const seats: Record<string, number> = { [from]: free };
    for (const [slot, p] of night.seated) seats[p] = slot;
    const at = night.seat(free, from, (at) => this.link.send({ k: "join", v: PROTOCOL, room: { ...room, seats }, brains: this.brains, at }, from));
    if (at < 0) return this.link.send({ k: "refuse", v: PROTOCOL, why: "started" }, from);
    for (const p of Object.keys(this.seats)) if (!(p in seats)) delete this.seats[p];
    Object.assign(this.seats, seats);
    this.onChange?.();
  }

  get players(): number {
    return Object.keys(this.seats).length;
  }

  setMode(mode: Mode): void {
    if (this.started) return;
    this.mode = mode;
    this.broadcast();
  }

  /** Fix the room and tell everyone. Returns the Room to build this host's LockstepPeer from. */
  start(seed: number, brains: Brains, delay = DEFAULT_DELAY): Room {
    if (this.started) return this.started;
    this.brains = brains;
    if (!Number.isInteger(seed) || seed < 0 || seed > SPEC.seeds.train[1]) throw new Error("room: seed out of range");
    const room: Room = { seed, mode: this.mode, host: this.link.id, seats: { ...this.seats }, delay };
    this.started = room;
    this.link.send({ k: "start", v: PROTOCOL, room, brains });
    return room;
  }

  private freeSeat(): number {
    const taken = new Set(Object.values(this.seats));
    for (let s = 0; s < MAX_PLAYERS; s++) if (!taken.has(s)) return s;
    return -1;
  }

  private broadcast(): void {
    this.link.send({ k: "lobby", v: PROTOCOL, mode: this.mode, seats: { ...this.seats } });
    this.onChange?.();
  }
}

/** A guest's side of the lobby. The host is whoever answers the hello first. */
export class GuestLobby {
  host: string | null = null;
  mode: Mode = "race";
  seats: Record<string, number> = {};
  refused: Refusal | null = null;
  /** The night to play: `at` is the first tick this player plays (0 from the start; later when joining mid-night). */
  started: { room: Room; brains: Brains; at: number } | null = null;
  hostLeft = false;
  onChange: (() => void) | null = null;

  constructor(private readonly link: RoomLink) {
    link.onMessage((m, from) => {
      if (!isLobbyMsg(m) || m.k === "hello") return;
      // A join (re)seats this player during the night, so it is read even after the start.
      if (m.k === "join") {
        if (m.v !== PROTOCOL || m.room.host !== from || !(this.link.id in m.room.seats)) return;
        if (this.host !== null && from !== this.host) return;
        this.host = from;
        this.hostLeft = false;
        this.refused = null;
        this.started = { room: m.room, brains: m.brains, at: m.at };
        this.onChange?.();
        return;
      }
      if (this.started) return;
      if (this.host !== null && from !== this.host) return;
      if (m.v !== PROTOCOL) {
        this.refused = "version";
      } else if (m.k === "refuse") {
        this.refused = m.why;
      } else if (m.k === "lobby") {
        this.host = from;
        this.mode = m.mode;
        this.seats = m.seats;
      } else if (m.k === "start") {
        // A start must come from the host it names, and seat this peer.
        if (m.room.host !== from || !(this.link.id in m.room.seats)) return;
        this.host = from;
        this.started = { room: m.room, brains: m.brains, at: 0 };
      }
      this.onChange?.();
    });
    link.onLeave((peer) => {
      if (peer !== this.host) return;
      this.hostLeft = true;
      this.onChange?.();
    });
  }

  /**
   * Ask for a seat. Repeat it when a new peer appears, in case the host joined after us. During the
   * night it asks to be seated again (after a reconnect, or after being dropped).
   */
  hello(): void {
    this.link.send({ k: "hello", v: PROTOCOL });
  }

  get seat(): number {
    return this.seats[this.link.id] ?? -1;
  }
}
