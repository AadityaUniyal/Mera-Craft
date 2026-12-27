/**
 * Who controls lighter 1 and the Shades in /play.
 *
 * Lighter 1:
 * - The scripted baseline (`scripted-v2@1`): the cast's ScriptedLighter, as in training.
 * - A trained policy shipped in public/models (manifest.json): greedy argmax of the
 *   policy logits from `observe(sim, "lighter", 1)`, exactly as NetPolicy(greedy=True)
 *   in training/lanternfall/v2/evaluate.py, which produced the test results on /lab.
 *
 * The Shades:
 * - The scripted team (`scripted-shades@1`): the cast's ShadeTeam.
 * - The trained Shade policy: one forward pass per Shade that can act, from its own
 *   `observe(sim, "shade", k)`, sampled from the softmax with a portable random stream,
 *   exactly as SampledShades in training/lanternfall/v2/portable.py. That is the same
 *   distribution the test evaluation sampled from, with a different random stream
 *   (eval/shade_sampler_check.json compares the two).
 *
 * Kept free of UI and fetch code so run-record replay (and the Worker) can import it.
 */

import manifest from "../../public/models/manifest.json";
import { forward, greedyAction, sampleAction, type PolicyNet } from "../policy/net";
import { Rng } from "../sim/sim";
import { Cast, SLOT_SHADES, brainSeed, type CastActions } from "../sim2/brains";
import { observe } from "../sim2/obs";
import { ACT_STAY, SPEC, type Sim } from "../sim2/sim";

export const SCRIPTED_ID = "scripted-v2@1";
export const SCRIPTED_SHADES_ID = "scripted-shades@1";

export interface ManifestBrain {
  id: string;
  character: string;
  role: string;
  mode: string;
  lighter?: number;
  file: string;
  bytes: number;
  sha256: string;
  n_actions: number;
  greedy: boolean;
  source: string;
  selection: string;
  trained_steps: number;
  test: { split: string; nights: number; results_commit: string; win_rate?: number; shade_reward?: Record<string, number>; scripted_shade_reward?: Record<string, number> };
}

export const MANIFEST_BRAINS: readonly ManifestBrain[] = manifest.brains;

const ids = (role: string) => MANIFEST_BRAINS.filter((b) => b.role === role).map((b) => b.id);
/** Every lighter-1 brain id a v2 or v3 run record may name. */
export const KNOWN_V2_BRAINS: ReadonlySet<string> = new Set([SCRIPTED_ID, ...ids("lighter")]);
/** Every Shade brain id a v3 run record may name. */
export const KNOWN_SHADE_BRAINS: ReadonlySet<string> = new Set([SCRIPTED_SHADES_ID, ...ids("shade")]);

export interface AgentBrain {
  readonly id: string;
  readonly label: string;
  readonly learned: boolean;
  /** The action for lighter 1, or null to let the scripted cast choose. */
  act(sim: Sim): number | null;
}

export const SCRIPTED_BRAIN: AgentBrain = {
  id: SCRIPTED_ID,
  label: "Scripted baseline",
  learned: false,
  act: () => null,
};

/** A trained lighter policy acting greedily for lighter `index`. */
export function netBrain(entry: ManifestBrain, net: PolicyNet, label: string): AgentBrain {
  if (net.nActions !== entry.n_actions) throw new Error(`policy ${entry.id}: n_actions ${net.nActions}, manifest says ${entry.n_actions}`);
  if (entry.role !== "lighter" || entry.lighter === undefined) throw new Error(`policy ${entry.id} is not a lighter brain`);
  const index = entry.lighter;
  return {
    id: entry.id,
    label,
    learned: true,
    act: (sim) => greedyAction(forward(net, observe(sim, "lighter", index)).logits),
  };
}

export interface ShadeBrain {
  readonly id: string;
  readonly label: string;
  readonly learned: boolean;
  /** One action per Shade (0 for a Shade that cannot act), or null to let the scripted team choose. */
  act(sim: Sim): number[] | null;
}

export const SCRIPTED_SHADES: ShadeBrain = {
  id: SCRIPTED_SHADES_ID,
  label: "Scripted Shades",
  learned: false,
  act: () => null,
};

/**
 * The trained Shade policy for one night. Stateful (it owns the night's random stream),
 * so build a new one per night with the night's seed.
 */
export function netShadeBrain(entry: ManifestBrain, net: PolicyNet, seed: number, label: string): ShadeBrain {
  if (entry.role !== "shade") throw new Error(`policy ${entry.id} is not a Shade brain`);
  if (net.nActions !== entry.n_actions) throw new Error(`policy ${entry.id}: n_actions ${net.nActions}, manifest says ${entry.n_actions}`);
  const rng = new Rng(brainSeed(seed, SLOT_SHADES));
  return {
    id: entry.id,
    label,
    learned: true,
    act: (sim) => {
      const acts = new Array<number>(sim.shades.length).fill(ACT_STAY);
      if (sim.tick % SPEC.shade.move_every !== 0) return acts;
      sim.shades.forEach((s, k) => {
        if (s.sated > 0) return;
        const logits = forward(net, observe(sim, "shade", k)).logits;
        acts[k] = sampleAction(logits, rng.next() / Rng.M);
      });
      return acts;
    },
  };
}

/**
 * Every unit's action for the next tick, from the state before it. `humans` maps lighter index to
 * the action a person chose; lighter 1, when no person controls it, is `brain` (or the scripted
 * cast if the brain returns null); the Shades are `shadeBrain` (or the scripted team).
 *
 * The call order is part of the contract: the scripted Shade team draws from its random stream on
 * every tick even when the trained Shades act, as in training, so the night's streams stay aligned.
 * GameSession (one player) and the lockstep host (lib/net/lockstep.ts) both decide ticks here.
 */
export function decideTick(
  sim: Sim,
  cast: Cast,
  humans: ReadonlyMap<number, number>,
  brain: AgentBrain,
  shadeBrain: ShadeBrain,
): CastActions {
  const over = new Map(humans);
  if (!over.has(1) && sim.lighters.length > 1) {
    const agent = brain.act(sim);
    if (agent !== null) over.set(1, agent);
  }
  const a = cast.actions(sim, over);
  const shades = shadeBrain.act(sim) ?? a.shades;
  return { ...a, shades };
}

