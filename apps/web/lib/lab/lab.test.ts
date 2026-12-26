/**
 * The /lab page must show exactly what the evaluation files say. These tests read the real files and
 * check the extracted rows field by field against them, and that a broken file is rejected.
 */

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { shadesLab } from "./shades";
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

describe("Shade lab rows", () => {
  const r = load("shades_results.json");
  const lab = shadesLab(r);

  it("covers both Keeper populations on the test split", () => {
    expect(lab.split).toBe(r.split);
    expect(lab.nights).toBe(r.nights_per_population);
    expect(lab.populations.map((p) => p.name)).toEqual(Object.keys(r.results));
  });

  it("copies the scripted, method and random summaries verbatim", () => {
    for (const p of lab.populations) {
      const blk = r.results[p.name];
      const s = blk.policies["baseline:scripted"].summary;
      expect(p.rows[0].reward).toEqual({ point: s.shade_reward.mean, ci: s.shade_reward.mean_ci95 });
      expect(p.rows[0].keepers).toEqual({ point: s.keeper_scores.mean, ci: s.keeper_scores.mean_ci95 });
      const methods = Object.keys(blk.methods);
      methods.forEach((m, i) => {
        const ms = blk.methods[m].summary;
        expect(p.rows[i + 1].embers).toEqual({ point: ms.embers_caught.mean, ci: ms.embers_caught.mean_ci95 });
        expect(p.vsScripted[m]).toEqual({
          point: blk.methods[m].paired_vs_scripted.shade_reward.mean_diff,
          ci: blk.methods[m].paired_vs_scripted.shade_reward.mean_diff_ci95,
        });
      });
      const rnd = blk.policies["baseline:random"].summary;
      expect(p.rows[p.rows.length - 1].reward.point).toBe(rnd.shade_reward.mean);
      expect(p.centralVsLocal).toEqual({ point: blk.central_vs_local.shade_reward.mean_diff, ci: blk.central_vs_local.shade_reward.mean_diff_ci95 });
    }
  });

  it("throws on a missing field instead of inventing one", () => {
    const broken = JSON.parse(JSON.stringify(r));
    delete broken.results.heldout.methods.central.summary.shade_reward;
    expect(() => shadesLab(broken)).toThrow(/shade_reward/);
  });
});
