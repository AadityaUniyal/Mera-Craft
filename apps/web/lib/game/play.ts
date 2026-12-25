/**
 * The /play setup on sim v2, shared by the game session and run-record replay
 * (kept free of UI code so the Worker can import it).
 */

import { Sim } from "../sim2/sim";

export type Mode = "race" | "coop";

/** The district type played in /play. Fixed per run-record version (see lib/runs/record.ts). */
export const PLAY_LAYOUT: readonly string[] = ["canal"];

/** Human is lighter 0; lighter 1 is Tallow (race, rival team) or Wick (coop, same team). */
export const newPlaySim = (seed: number, mode: Mode): Sim =>
  new Sim(seed, { districts: 1, teams: mode === "coop" ? [0, 0] : [0, 1], layout: PLAY_LAYOUT });
