/**
 * The /lab page must show exactly what the evaluation files say. These tests read the real files and
 * check the extracted rows field by field against them, and that a broken file is rejected.
 */

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { tallowLab } from "./tallow";

const EVAL = resolve(__dirname, "../../../../eval");
const load = (name: string) => JSON.parse(readFileSync(resolve(EVAL, name), "utf-8"));

describe("Tallow lab rows", () => {
  const r = load("results.json");
  const lab = tallowLab(r);

  it("copies the scripted, aggregate and paired numbers verbatim", () => {
    const scripted = lab.rows.find((x) => x.label === "Hand-written brain")!;
    expect(scripted.score).toEqual({ point: r.baselines.scripted.metrics.tallow_score.iqm, ci: r.baselines.scripted.metrics.tallow_score.iqm_ci95 });
    expect(scripted.winRate).toBe(r.baselines.scripted.win_rate);
    const ppo = lab.rows.find((x) => x.label === "BC + PPO")!;
    expect(ppo.diff).toEqual({ point: r.aggregate.metrics.diff.iqm, ci: r.aggregate.metrics.diff.iqm_ci95_stratified });
    expect(ppo.winRate).toBe(r.aggregate.win_rate);
    expect(lab.vsScripted.point).toBe(r.aggregate.paired_vs_scripted.diff.mean_diff);
    expect(lab.vsInit.ci).toEqual(r.aggregate_paired_vs_init.diff.mean_diff_ci95);
    expect(lab.nights).toBe(r.nights);
  });

  it("reports the BC-only range over its runs", () => {
    const bc = lab.rows.find((x) => x.label === "Behaviour cloning only")!;
    const iqms = r.init_runs.map((o: { metrics: { diff: { iqm: number } } }) => o.metrics.diff.iqm);
    expect(bc.diff).toEqual({ lo: Math.min(...iqms), hi: Math.max(...iqms) });
  });

  it("lists exactly the scenario cases that no run passed", () => {
    const names = Object.keys(r.baselines.scripted.scenarios.cases);
    const expected = names.filter((c) => r.runs.every((run: { scenarios: { cases: Record<string, { passed: boolean }> } }) => !run.scenarios.cases[c].passed));
    expect(lab.failedCases).toEqual(expected);
  });

  it("throws on a missing field instead of inventing one", () => {
    const broken = JSON.parse(JSON.stringify(r));
    delete broken.aggregate.metrics.diff;
    expect(() => tallowLab(broken)).toThrow(/aggregate\.metrics\.diff/);
  });
});
