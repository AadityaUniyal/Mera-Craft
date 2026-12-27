/**
 * GameSession: runs sim v2 at a fixed 5 Hz tick for real-time play.
 * The renderer reads `alpha` and the previous/current snapshots to interpolate
 * between ticks, so the game looks smooth while the rules stay identical to training.
 *
 * One district (PLAY_LAYOUT). The human is lighter 0. Lighter 1 is controlled by an
 * AgentBrain (lib/game/agents.ts): the trained Tallow in race mode when its weights
 * loaded, otherwise the scripted baseline. The Shades are a ShadeBrain: the trained team
 * when its weights loaded, otherwise the scripted team. Every other unit (thief, merchant,
 * Wick in co-op) uses the scripted cast, exactly as `Cast(sim, seed)` does in training/lanternfall/v2.
 */

import { Cast } from "../sim2/brains";
import { SPEC, type Sim } from "../sim2/sim";
import { buildRunRecord, type RunRecord } from "../runs/record";
import { SCRIPTED_BRAIN, SCRIPTED_SHADES, decideTick, type AgentBrain, type ShadeBrain } from "./agents";
import { HITSTOP_MS } from "./feel";
import { HumanInput } from "./humanInput";
import { newPlaySim, type Mode } from "./play";

export { PLAY_LAYOUT, newPlaySim, type Mode } from "./play";

export const TICK_MS = 1000 / SPEC.tick_hz;
const MAX_CATCHUP_TICKS = 5;

export interface Pos {
  x: number;
  y: number;
}
export interface Snapshot {
  lighters: Pos[];
  shades: Pos[];
  thief: Pos | null;
  merchant: Pos | null;
}

export interface TickEvent {
  type: string;
  tick: number;
  lighter?: number;
}

/**
 * What the 3D scene reads from a night, one player's or a room's (lib/net/netSession.ts).
 * The scene never changes the simulation; it calls update() once per frame.
 */
export interface ViewSession {
  readonly sim: Sim;
  readonly mode: Mode;
  readonly seed: number;
  readonly done: boolean;
  /** Positions before the latest tick, and how far (0..1) the renderer is towards the next one. */
  readonly prev: Snapshot;
  readonly alpha: number;
  readonly lastEvents: readonly TickEvent[];
  /** Sim tick of this screen's player's latest catch, or -1 (the camera shakes on it). */
  readonly lastCatchTick: number;
  /** True when a person, not Tallow or Wick, controls lighter 1. */
  readonly lighter1Person: boolean;
  paused: boolean;
  update(dtMs: number): void;
  /**
   * Where to draw lighter i this frame: between `prev` and `cur` at `alpha`. Usually the last two
   * ticks; for a room's own Keeper with prediction on, its predicted position (lib/net/predict.ts).
   */
  lighterView(i: number): { prev: Pos; cur: Pos; alpha: number };
}

/** The keys a person can press, for lib/game/input.ts. */
export interface Controls {
  readonly paused: boolean;
  readonly done: boolean;
  pressDir(dir: number): void;
  releaseDir(dir: number): void;
  releaseAll(): void;
  queueInteract(): void;
  queueTool(): void;
  queuePing(): void;
}

const pos = (u: { x: number; y: number } | null): Pos | null => (u ? { x: u.x, y: u.y } : null);
export const snapshot = (sim: Sim): Snapshot => ({
  lighters: sim.lighters.map((l) => ({ x: l.x, y: l.y })),
  shades: sim.shades.map((s) => ({ x: s.x, y: s.y })),
  thief: pos(sim.thief),
  merchant: pos(sim.merchant),
});

export class GameSession implements ViewSession, Controls {
  readonly lighter1Person = false;
  readonly sim: Sim;
  readonly mode: Mode;
  readonly seed: number;
  readonly brain: AgentBrain;
  readonly shadeBrain: ShadeBrain;
  private readonly cast: Cast;
  private acc = 0;
  private readonly input = new HumanInput();
  readonly humanActions: number[] = [];
  readonly agentActions: number[] = [];
  prev: Snapshot;
  alpha = 0;
  paused = false;
  /** Increases every tick; lets UI subscribers know something changed. */
  version = 0;
  lastEvents: TickEvent[] = [];
  /** Wall-clock milliseconds still to wait before the next tick (hitstop after the human is caught). */
  hitstopMs = 0;
  /** Sim tick of the human's most recent catch, or -1; the renderer keys its shake on it. */
  lastCatchTick = -1;
  /**
   * When set, this picks lighter 0's action every tick instead of the keyboard (the home page's
   * attract mode, lib/game/attract.ts). It is called once per tick, before the other brains.
   */
  autopilot: ((sim: Sim) => number) | null = null;

  /** `shadeBrain` must be built for this night's seed (it owns the night's random stream). */
  constructor(seed: number, mode: Mode, brain: AgentBrain = SCRIPTED_BRAIN, shadeBrain: ShadeBrain = SCRIPTED_SHADES) {
    this.seed = seed;
    this.mode = mode;
    this.brain = brain;
    this.shadeBrain = shadeBrain;
    this.sim = newPlaySim(seed, mode);
    this.cast = new Cast(this.sim, seed);
    this.prev = snapshot(this.sim);
  }

  get done(): boolean {
    return this.sim.done;
  }

  lighterView(i: number): { prev: Pos; cur: Pos; alpha: number } {
    return { prev: this.prev.lighters[i], cur: this.sim.lighters[i], alpha: this.alpha };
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

  /** Advance one tick with an explicit human action (also used by tests and replays). */
  tick(humanAction: number): void {
    if (this.sim.done) return;
    this.prev = snapshot(this.sim);
    const a = decideTick(this.sim, this.cast, new Map([[0, humanAction]]), this.brain, this.shadeBrain);
    const res = this.sim.step(a.lighters, a.shades, a.thief, a.merchant);
    this.humanActions.push(humanAction);
    this.agentActions.push(a.lighters[1]);
    const t = this.sim.tick;
    this.lastEvents = res.events.map((e) => ({ type: e.type, tick: t, lighter: "lighter" in e ? e.lighter : undefined }));
    if (res.events.some((e) => e.type === "caught" && e.lighter === 0)) {
      this.hitstopMs = HITSTOP_MS;
      this.lastCatchTick = t;
    }
    this.version++;
  }

  /** Call once per animation frame. */
  update(dtMs: number): void {
    if (this.paused || this.sim.done) return;
    let dt = Math.min(dtMs, TICK_MS * MAX_CATCHUP_TICKS);
    if (this.hitstopMs > 0) {
      const wait = Math.min(dt, this.hitstopMs);
      this.hitstopMs -= wait;
      dt -= wait;
    }
    this.acc += dt;
    while (this.acc >= TICK_MS && !this.sim.done && this.hitstopMs <= 0) {
      this.acc -= TICK_MS;
      this.tick(this.autopilot ? this.autopilot(this.sim) : this.input.next());
    }
    this.alpha = this.sim.done ? 1 : Math.min(1, this.acc / TICK_MS);
  }

  humanScore(): number {
    return this.sim.teamScore(this.sim.lighters[0].team);
  }

  agentScore(): number {
    return this.sim.teamScore(this.sim.lighters[1].team);
  }

  toRecord(anonId: string): RunRecord {
    return buildRunRecord({
      seed: this.seed,
      mode: this.mode,
      agentBrain: this.brain.id,
      shadeBrain: this.shadeBrain.id,
      humanActions: this.humanActions,
      agentActions: this.agentActions,
      humanScore: this.humanScore(),
      agentScore: this.agentScore(),
      anonId,
    });
  }
}

/** Same map for everyone on a given UTC day; drawn from the training seed range. */
export function dailySeed(date = new Date()): number {
  const day = date.toISOString().slice(0, 10);
  let h = 2166136261;
  for (let i = 0; i < day.length; i++) h = Math.imul((h ^ day.charCodeAt(i)) >>> 0, 16777619) >>> 0;
  return h % (SPEC.seeds.train[1] + 1);
}

export function randomTrainSeed(): number {
  return Math.floor(Math.random() * (SPEC.seeds.train[1] + 1));
}
