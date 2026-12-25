/**
 * Who controls lighter 1 in /play.
 *
 * - The scripted baseline (`scripted-v2@1`): the cast's ScriptedLighter, as in training.
 * - A trained policy shipped in public/models (manifest.json): greedy argmax of the
 *   policy logits from `observe(sim, "lighter", 1)`, exactly as NetPolicy(greedy=True)
 *   in training/lanternfall/v2/evaluate.py, which produced the test results on /lab.
 *
 * Kept free of UI and fetch code so run-record replay (and the Worker) can import it.
 */

import manifest from "../../public/models/manifest.json";
import { forward, greedyAction, type PolicyNet } from "../policy/net";
import { observe } from "../sim2/obs";
import type { Sim } from "../sim2/sim";

export const SCRIPTED_ID = "scripted-v2@1";

export interface ManifestBrain {
  id: string;
  character: string;
  role: string;
  mode: string;
  lighter: number;
  file: string;
  bytes: number;
  sha256: string;
  n_actions: number;
  greedy: boolean;
  source: string;
  selection: string;
  trained_steps: number;
  test: { split: string; nights: number; win_rate: number; results_commit: string };
}

export const MANIFEST_BRAINS: readonly ManifestBrain[] = manifest.brains;

/** Every brain id a v2 run record may name. */
export const KNOWN_V2_BRAINS: ReadonlySet<string> = new Set([SCRIPTED_ID, ...MANIFEST_BRAINS.map((b) => b.id)]);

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
  const index = entry.lighter;
  return {
    id: entry.id,
    label,
    learned: true,
    act: (sim) => greedyAction(forward(net, observe(sim, "lighter", index)).logits),
  };
}
