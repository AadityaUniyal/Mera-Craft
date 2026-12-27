/**
 * One person's keyboard state between ticks, turned into one action per tick. Shared by
 * one-player /play (GameSession) and rooms (NetSession), so both read keys the same way.
 */

import { ACT_INTERACT, ACT_PING, ACT_STAY, ACT_TOOL } from "../sim2/sim";

export class HumanInput {
  private held: number[] = []; // most recent last; values 1..4
  /** One-shot action (interact, tool or ping) for the next tick. */
  private queued = 0;
  /** Last direction pressed since the previous tick, so a tap shorter than a tick still moves. */
  private tapped = 0;

  pressDir(dir: number): void {
    this.held = this.held.filter((d) => d !== dir);
    this.held.push(dir);
    this.tapped = dir;
  }

  releaseDir(dir: number): void {
    this.held = this.held.filter((d) => d !== dir);
  }

  releaseAll(): void {
    this.held = [];
    this.tapped = 0;
  }

  queueInteract(): void {
    this.queued = ACT_INTERACT;
  }

  queueTool(): void {
    this.queued = ACT_TOOL;
  }

  queuePing(): void {
    this.queued = ACT_PING;
  }

  /** What next() would return now, without using it up (for drawing a prediction). */
  peek(): number {
    if (this.queued) return this.queued;
    if (this.held.length) return this.held[this.held.length - 1];
    return this.tapped || ACT_STAY;
  }

  /**
   * The action for the next tick: a queued one-shot action wins, then the most recent held
   * direction, then a direction tapped and released since the last tick.
   */
  next(): number {
    const tapped = this.tapped;
    this.tapped = 0;
    if (this.queued) {
      const a = this.queued;
      this.queued = 0;
      return a;
    }
    if (this.held.length) return this.held[this.held.length - 1];
    return tapped || ACT_STAY;
  }
}
