/**
 * GameSession: runs the shared sim at a fixed 5 Hz tick for real-time play.
 * The renderer reads `alpha` and the previous/current snapshots to interpolate
 * between ticks, so the game looks smooth while the rules stay identical to training.
 */

import { ScriptedBrain, type Brain } from "../sim/brains";
import { ACT_INTERACT, ACT_STAY, SPEC, Sim } from "../sim/sim";
import { buildRunRecord, type RunRecord } from "../runs/record";

export const TICK_MS = 1000 / SPEC.tick_hz;
const MAX_CATCHUP_TICKS = 5;

export type Mode = "race" | "coop";

export interface Pos {
  x: number;
  y: number;
}
export interface Snapshot {
  lighters: Pos[];
  shades: Pos[];
}

/** The agent brain currently shipped in the game. Week 2: scripted baseline only (no trained model yet). */
export const AGENT_BRAIN = { id: "scripted@1", label: "Scripted baseline", learned: false } as const;

const snapshot = (sim: Sim): Snapshot => ({
  lighters: sim.lighters.map((l) => ({ x: l.x, y: l.y })),
  shades: sim.shades.map((s) => ({ x: s.x, y: s.y })),
});

export class GameSession {
  readonly sim: Sim;
  readonly mode: Mode;
  readonly seed: number;
  private readonly agent: Brain;
  private acc = 0;
  private heldDirs: number[] = []; // most recent last; values 1..4
  private interactQueued = false;
  /** Last direction pressed since the previous tick, so a tap shorter than a tick still moves. */
  private tapped = 0;
  readonly humanActions: number[] = [];
  readonly agentActions: number[] = [];
  prev: Snapshot;
  alpha = 0;
  paused = false;
  /** Increases every tick; lets UI subscribers know something changed. */
  version = 0;
  lastEvents: { type: string; lighter: number; tick: number }[] = [];

  constructor(seed: number, mode: Mode) {
    this.seed = seed;
    this.mode = mode;
    this.sim = new Sim(seed, mode === "coop");
    this.agent = new ScriptedBrain(seed, 1);
    this.prev = snapshot(this.sim);
  }

  get done(): boolean {
    return this.sim.done;
  }

  pressDir(dir: number): void {
    this.heldDirs = this.heldDirs.filter((d) => d !== dir);
    this.heldDirs.push(dir);
    this.tapped = dir;
  }

  releaseDir(dir: number): void {
    this.heldDirs = this.heldDirs.filter((d) => d !== dir);
  }

  releaseAll(): void {
    this.heldDirs = [];
    this.tapped = 0;
  }

  queueInteract(): void {
    this.interactQueued = true;
  }

  /**
   * The human's action for the next tick: a queued interact wins, then the most recent
   * held direction, then a direction tapped and released since the last tick.
   */
  private nextHumanAction(): number {
    const tapped = this.tapped;
    this.tapped = 0;
    if (this.interactQueued) {
      this.interactQueued = false;
      return ACT_INTERACT;
    }
    if (this.heldDirs.length) return this.heldDirs[this.heldDirs.length - 1];
    return tapped || ACT_STAY;
  }

  /** Advance one tick with an explicit human action (also used by tests and replays). */
  tick(humanAction: number): void {
    if (this.sim.done) return;
    this.prev = snapshot(this.sim);
    const agentAction = this.agent.act(this.sim, 1);
    const res = this.sim.step([humanAction, agentAction]);
    this.humanActions.push(humanAction);
    this.agentActions.push(agentAction);
    const t = this.sim.tick;
    this.lastEvents = res.events.map((e) => ({ type: e.type, lighter: e.lighter, tick: t }));
    this.version++;
  }

  /** Call once per animation frame. */
  update(dtMs: number): void {
    if (this.paused || this.sim.done) return;
    this.acc += Math.min(dtMs, TICK_MS * MAX_CATCHUP_TICKS);
    while (this.acc >= TICK_MS && !this.sim.done) {
      this.acc -= TICK_MS;
      this.tick(this.nextHumanAction());
    }
    this.alpha = this.sim.done ? 1 : this.acc / TICK_MS;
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
      agentBrain: AGENT_BRAIN.id,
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
