/**
 * A simulated network for lockstep peers in one tab (tests and the /lab/lockstep demo).
 *
 * Each message is delayed by `latencyMs` plus a uniform random share of `jitterMs`, one way, and
 * arrives in the order it was sent on its link, as on a reliable ordered WebRTC data channel.
 * Messages are serialised to JSON and back, so peers never share objects. The random stream is
 * seeded, so a test run is the same every time. `tamper` lets a test change or drop a message.
 */

import { Rng } from "../sim/sim";
import type { Msg, Transport } from "./lockstep";

/** A Transport that also reports peers leaving, as a real room does. */
export interface Link<M> extends Transport<M> {
  onLeave(fn: (peer: string) => void): void;
}

interface InFlight {
  at: number;
  seq: number;
  from: string;
  to: string;
  data: string;
}

export class LoopbackNet<M = Msg> {
  /** Simulated milliseconds since the net was made. */
  now = 0;
  latencyMs: number;
  jitterMs: number;
  /** Return a changed message, or null to drop it. */
  tamper: ((msg: M, from: string, to: string) => M | null) | null = null;
  /** Messages delivered so far, for the overlay. */
  delivered = 0;

  private readonly rng: Rng;
  private readonly handlers = new Map<string, ((msg: M, from: string) => void)[]>();
  private readonly leaveHandlers = new Map<string, ((peer: string) => void)[]>();
  private readonly lastAt = new Map<string, number>();
  private queue: InFlight[] = [];
  private seq = 0;

  constructor(latencyMs = 40, jitterMs = 0, seed = 1) {
    this.latencyMs = latencyMs;
    this.jitterMs = jitterMs;
    this.rng = new Rng(seed);
  }

  endpoint(id: string): Link<M> {
    if (this.handlers.has(id)) throw new Error(`loopback: ${id} already joined`);
    this.handlers.set(id, []);
    this.leaveHandlers.set(id, []);
    return {
      id,
      send: (msg, to) => {
        if (!this.handlers.has(id)) return;
        for (const peer of this.handlers.keys()) if (peer !== id && (to === undefined || to === peer)) this.post(id, peer, msg);
      },
      onMessage: (fn) => {
        this.handlers.get(id)?.push(fn);
      },
      onLeave: (fn) => {
        this.leaveHandlers.get(id)?.push(fn);
      },
    };
  }

  /** Take a peer off the net: its messages in flight are lost and the others hear that it left. */
  disconnect(id: string): void {
    if (!this.handlers.delete(id)) return;
    this.leaveHandlers.delete(id);
    this.queue = this.queue.filter((q) => q.from !== id && q.to !== id);
    for (const fns of this.leaveHandlers.values()) for (const fn of fns) fn(id);
  }

  /** Messages still in flight. */
  get inFlight(): number {
    return this.queue.length;
  }

  private post(from: string, to: string, msg: M): void {
    const link = `${from}>${to}`;
    const jitter = this.jitterMs > 0 ? (this.rng.next() / Rng.M) * this.jitterMs : 0;
    const at = Math.max(this.lastAt.get(link) ?? 0, this.now + this.latencyMs + jitter);
    this.lastAt.set(link, at);
    this.queue.push({ at, seq: this.seq++, from, to, data: JSON.stringify(msg) });
  }

  /** Move simulated time forward and deliver every message that is due, oldest first. */
  advance(ms: number): void {
    const until = this.now + ms;
    for (;;) {
      let next = -1;
      for (let i = 0; i < this.queue.length; i++) {
        const q = this.queue[i];
        if (q.at <= until && (next < 0 || q.at < this.queue[next].at || (q.at === this.queue[next].at && q.seq < this.queue[next].seq))) next = i;
      }
      if (next < 0) break;
      const q = this.queue.splice(next, 1)[0];
      this.now = Math.max(this.now, q.at);
      let msg: M | null = JSON.parse(q.data) as M;
      if (this.tamper) msg = this.tamper(msg, q.from, q.to);
      const fns = this.handlers.get(q.to);
      if (msg && fns) {
        this.delivered++;
        for (const fn of fns) fn(msg, q.from);
      }
    }
    this.now = until;
  }
}
