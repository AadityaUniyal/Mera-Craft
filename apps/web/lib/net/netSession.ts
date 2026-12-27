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
import { snapshot, type Controls, type Snapshot, type TickEvent, type ViewSession } from "../game/session";
import type { Mode } from "../game/play";
import type { Sim } from "../sim2/sim";
import { LockstepPeer, type Room, type Transport } from "./lockstep";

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
  private readonly input = new HumanInput();
  private last = -1;

  constructor(room: Room, transport: Transport, opts: { brain?: AgentBrain; shadeBrain?: ShadeBrain; now?: () => number } = {}) {
    this.peer = new LockstepPeer({ room, transport, brain: opts.brain, shadeBrain: opts.shadeBrain });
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
      this.version++;
    };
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
