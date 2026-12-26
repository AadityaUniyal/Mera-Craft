/**
 * Reads eval/shades_results.json (written only by training/scripts/eval_shades.py) into /lab rows.
 * Same rule as tallow.ts: fields are copied, never computed; a missing field throws.
 */

import { list, num, pair, type Estimate } from "./tallow";

type Json = unknown;

export interface ShadeRow {
  label: string;
  note: string;
  reward: Estimate; // mean Shade reward per night, 95% CI
  embers: Estimate; // mean embers taken per night
  keepers: Estimate; // mean Keeper score per night (lower is better for Shades)
}

export interface ShadePopulation {
  name: string;
  label: string;
  rows: ShadeRow[];
  vsScripted: Record<string, Estimate>; // per method: paired mean difference in Shade reward
  centralVsLocal: Estimate | null;
  centralVsBc: Estimate | null;
}

export interface ShadesLab {
  split: string;
  nights: number;
  createdUtc: string;
  populations: ShadePopulation[];
}

const mean = (o: Json, base: (string | number)[]): Estimate => ({ point: num(o, [...base, "mean"]), ci: pair(o, [...base, "mean_ci95"]) });

const POP_LABEL: Record<string, string> = {
  train: "Keepers the Shades trained against",
  heldout: "Held-out Keepers, never seen in training",
};
const METHOD_LABEL: Record<string, [string, string]> = {
  central: ["MAPPO (centralised critic)", "runs"],
  local: ["Decentralised critic (ablation)", "runs"],
  bc: ["Behaviour cloning only", "runs"],
};

function has(o: Json, k: string): boolean {
  return o !== null && typeof o === "object" && k in (o as Record<string, unknown>);
}

export function shadesLab(r: Json): ShadesLab {
  const results = (r as Record<string, unknown>).results;
  if (!results || typeof results !== "object") throw new Error("lab: shades results file has no results");
  const populations: ShadePopulation[] = Object.keys(results).map((p) => {
    const base = ["results", p];
    const row = (path: (string | number)[], label: string, note: string): ShadeRow => ({
      label,
      note,
      reward: mean(r, [...path, "summary", "shade_reward"]),
      embers: mean(r, [...path, "summary", "embers_caught"]),
      keepers: mean(r, [...path, "summary", "keeper_scores"]),
    });
    const rows: ShadeRow[] = [row([...base, "policies", "baseline:scripted"], "Hand-written Shades", "the scripted reference")];
    const vsScripted: Record<string, Estimate> = {};
    const methods = (r as { results: Record<string, { methods: Record<string, unknown> }> }).results[p].methods ?? {};
    for (const m of Object.keys(methods)) {
      const [label] = METHOD_LABEL[m] ?? [m, "runs"];
      rows.push(row([...base, "methods", m], label, `${num(r, [...base, "methods", m, "n_runs"])} runs, per-night mean`));
      vsScripted[m] = {
        point: num(r, [...base, "methods", m, "paired_vs_scripted", "shade_reward", "mean_diff"]),
        ci: pair(r, [...base, "methods", m, "paired_vs_scripted", "shade_reward", "mean_diff_ci95"]),
      };
    }
    rows.push(row([...base, "policies", "baseline:random"], "Random moves", "a floor"));
    const blk = (results as Record<string, unknown>)[p];
    const cmp = (key: string): Estimate | null =>
      has(blk, key)
        ? { point: num(r, [...base, key, "shade_reward", "mean_diff"]), ci: pair(r, [...base, key, "shade_reward", "mean_diff_ci95"]) }
        : null;
    return { name: p, label: POP_LABEL[p] ?? p, rows, vsScripted, centralVsLocal: cmp("central_vs_local"), centralVsBc: cmp("central_vs_bc") };
  });
  list(r, ["map_seeds"]);
  return {
    split: String((r as Record<string, unknown>).split),
    nights: num(r, ["nights_per_population"]),
    createdUtc: String((r as Record<string, unknown>).created_utc),
    populations,
  };
}
