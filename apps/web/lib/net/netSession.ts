/**
 * A room's night as the 3D scene sees it (Phase 7.2): a LockstepPeer plus what the renderer reads
 * (previous positions, interpolation, events, this screen's catches) and this screen's keyboard.
 *
 * Time comes from the real clock, not from the caller: the scene calls update() every animation
 * frame, and the page also calls pump() from a timer, because a hidden tab gets no animation frames
 * and one frozen peer would hold the whole room. Calling both is safe.
 */

import type { AgentBrain, ShadeBrain } from "../game/agents";
import { HumanInput } from "../game/humanInput";
import { snapshot, type Controls, type Pos, type Snapshot, type TickEvent, type ViewSession } from "../game/session";
import type { Mode } from "../game/play";
import type { Sim } from "../sim2/sim";
import { LockstepPeer, type Room, type SeatChange, type Transport } from "./lockstep";
import { chase, predictPath } from "./predict";

/** The drawn own Keeper catches up with its predicted position at up to this many cells per tick. */
const CHASE_CELLS_PER_TICK = 2;

export interface PredictionStats {
  /** Ticks whose own position was predicted `delay` ticks ahead and then confirmed. */
  checked: number;
  /** Of those, how many the confirmed sim put somewhere else (a Shade caught the Keeper on the way). */
  wrong: number;
  /** Sum of the distances (cells) of the wrong ones. */
  wrongCells: number;
}

/** The longest gap one pump may cover; longer gaps (a laptop waking up) are dropped, not replayed at once. */
const MAX_GAP_MS = 1000;

export class NetSession implements ViewSession, Controls {
  readonly peer: LockstepPeer;
  readonly mode: Mode;
  readonly seed: number;
  readonly lighter1Person: boolean;
  prev: Snapshot;
  lastEvents: TickEvent[] = [];
  lastCatchTick = -1;
  /** A room cannot pause for one player; kept for the shared interface. */
  paused = false;
  /** Increases every tick; lets UI subscribers know something changed. */
  version = 0;
  /** Draw this screen's own Keeper where its inputs will take it (Phase 7.3). */
  predict: boolean;
  readonly prediction: PredictionStats = { checked: 0, wrong: 0, wrongCells: 0 };
  /** Lighters a person was seated in but the host's bot plays now (they left or were dropped). */
  readonly botSeats = new Set<number>();
  /** Called on every seat change, after botSeats is updated. */
  onSeat: ((c: SeatChange) => void) | null = null;
  private readonly input = new HumanInput();
  private last = -1;
  /** The drawn own Keeper and the position it is heading for. */
  private shown: Pos | null = null;
  private target: Pos | null = null;
  /** Tick -> own position predicted for it, waiting for the confirmed sim to reach that tick. */
  private readonly forecasts = new Map<number, Pos>();

  constructor(
    room: Room,
    transport: Transport,
    opts: {
      brain?: AgentBrain;
      shadeBrain?: ShadeBrain;
      now?: () => number;
      predict?: boolean;
      tickMs?: number;
      /** First tick this player plays, when joining mid-night. */
      joinAt?: number;
      dropAfterMs?: number;
    } = {},
  ) {
    this.peer = new LockstepPeer({
      room,
      transport,
      brain: opts.brain,
      shadeBrain: opts.shadeBrain,
      tickMs: opts.tickMs,
      joinAt: opts.joinAt,
      dropAfterMs: opts.dropAfterMs,
    });
    this.predict = opts.predict ?? true;
    this.now = opts.now ?? (() => performance.now());
    this.mode = room.mode;
    this.seed = room.seed;
    this.lighter1Person = Object.values(room.seats).includes(1);
    this.prev = snapshot(this.peer.sim);
    this.peer.sample = () => this.input.next();
    this.peer.onBeforeTick = () => {
      this.prev = snapshot(this.peer.sim);
    };
    this.peer.onTick = (_frame, events) => {
      const t = this.peer.sim.tick;
      this.lastEvents = events.map((e) => ({ type: e.type, tick: t, lighter: "lighter" in e ? e.lighter : undefined }));
      if (events.some((e) => e.type === "caught" && e.lighter === this.peer.slot)) this.lastCatchTick = t;
      this.scoreForecast(t);
      this.version++;
    };
    this.peer.onSeat = (c) => {
      if (c.peer === null) this.botSeats.add(c.slot);
      else this.botSeats.delete(c.slot);
      this.version++;
      this.onSeat?.(c);
    };
  }

  /** Stop taking part (a newer session replaces this one after a rejoin). */
  close(): void {
    this.peer.close();
    this.last = -1;
  }

  private readonly now: () => number;

  get sim(): Sim {
    return this.peer.sim;
  }

  get done(): boolean {
    return this.peer.done;
  }

  get alpha(): number {
    return this.peer.alpha;
  }

  start(): void {
    this.last = this.now();
    this.peer.start();
  }

  /** Advance by the real time since the last call. */
  pump(): void {
    if (this.last < 0) return;
    const now = this.now();
    const dt = Math.min(now - this.last, MAX_GAP_MS);
    this.last = now;
    if (dt > 0) this.peer.update(dt);
    this.updatePrediction(dt);
  }

  /** The own Keeper's predicted position now: `delay` + 1 ticks ahead of the confirmed sim, at alpha. */
  predictedNow(): Pos | null {
    const slot = this.peer.slot;
    // Nothing to predict for a lighter someone else (the bot) is moving.
    if (!this.peer.playing) return null;
    const t = this.peer.sim.tick;
    const inputs: number[] = [];
    for (let k = 0; k < this.peer.room.delay; k++) inputs.push(this.peer.ownInputs.get(t + k) ?? 0);
    inputs.push(this.peer.done ? 0 : this.input.peek());
    const path = predictPath(this.peer.sim, slot, inputs);
    const a = this.peer.alpha;
    const from = path[path.length - 2];
    const to = path[path.length - 1];
    if (!this.peer.done && !this.forecasts.has(t + this.peer.room.delay)) this.forecasts.set(t + this.peer.room.delay, from);
    return { x: from.x + (to.x - from.x) * a, y: from.y + (to.y - from.y) * a };
  }

  private updatePrediction(dt: number): void {
    const target = this.predictedNow();
    if (!target) {
      this.shown = this.target = null;
      this.forecasts.clear();
      return;
    }
    this.target = target;
    const maxStep = (CHASE_CELLS_PER_TICK * Math.max(dt, 0)) / this.peer.tickMs;
    this.shown = this.shown ? chase(this.shown, target, maxStep) : target;
  }

  /** Compare what was predicted for tick t with where the sim put the Keeper. */
  private scoreForecast(t: number): void {
    const f = this.forecasts.get(t);
    if (!f || this.peer.slot < 0) return;
    this.forecasts.delete(t);
    const lt = this.peer.sim.lighters[this.peer.slot];
    this.prediction.checked++;
    const d = Math.abs(lt.x - f.x) + Math.abs(lt.y - f.y);
    if (d > 0) {
      this.prediction.wrong++;
      this.prediction.wrongCells += d;
    }
  }

  lighterView(i: number): { prev: Pos; cur: Pos; alpha: number } {
    if (this.predict && i === this.peer.slot && this.shown && this.target) {
      // Drawn at `shown`, facing and walking towards `target` (alpha 0 keeps it at prev).
      return { prev: this.shown, cur: this.target, alpha: 0 };
    }
    return { prev: this.prev.lighters[i], cur: this.peer.sim.lighters[i], alpha: this.peer.alpha };
  }

  /** The scene's per-frame call; the argument is ignored in favour of the real clock (see above). */
  update(): void {
    this.pump();
  }

  /** This screen's team score and the other team's (race), or the shared score (co-op). */
  scores(): { mine: number; rival: number | null } {
    const sim = this.peer.sim;
    const me = sim.lighters[Math.max(0, this.peer.slot)];
    const other = sim.lighters.find((l) => l.team !== me.team);
    return { mine: sim.teamScore(me.team), rival: other ? sim.teamScore(other.team) : null };
  }

  pressDir(dir: number): void {
    this.input.pressDir(dir);
  }
  releaseDir(dir: number): void {
    this.input.releaseDir(dir);
  }
  releaseAll(): void {
    this.input.releaseAll();
  }
  queueInteract(): void {
    this.input.queueInteract();
  }
  queueTool(): void {
    this.input.queueTool();
  }
  queuePing(): void {
    this.input.queuePing();
  }
}
