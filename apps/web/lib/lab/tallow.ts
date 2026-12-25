/**
 * Reads eval/results.json (written only by training/scripts/eval_tallow.py) into the rows the /lab page
 * shows. Nothing here computes or rounds a result for display beyond formatting: every number is a field
 * of the file. A missing or malformed field throws, so a broken file fails the build instead of showing
 * a made-up value.
 */

type Json = unknown;

function get(obj: Json, path: (string | number)[]): Json {
  let cur: Json = obj;
  for (const k of path) {
    if (cur === null || typeof cur !== "object" || !(k in (cur as Record<string, unknown>))) {
      throw new Error(`lab: results file has no ${path.join(".")}`);
    }
    cur = (cur as Record<string | number, unknown>)[k];
  }
  return cur;
}

export function num(obj: Json, path: (string | number)[]): number {
  const v = get(obj, path);
  if (typeof v !== "number" || !Number.isFinite(v)) throw new Error(`lab: ${path.join(".")} is not a number`);
  return v;
}

export function pair(obj: Json, path: (string | number)[]): [number, number] {
  const v = get(obj, path);
  if (!Array.isArray(v) || v.length !== 2 || v.some((x) => typeof x !== "number")) throw new Error(`lab: ${path.join(".")} is not a [lo, hi] pair`);
  return [v[0] as number, v[1] as number];
}

export function list(obj: Json, path: (string | number)[]): Json[] {
  const v = get(obj, path);
  if (!Array.isArray(v)) throw new Error(`lab: ${path.join(".")} is not a list`);
  return v;
}

export interface Estimate {
  point: number;
  ci: [number, number];
}

export interface TallowRow {
  label: string;
  note: string;
  score: Estimate | { lo: number; hi: number }; // a range when the row spans several runs without an aggregate
  diff: Estimate | { lo: number; hi: number };
  winRate: number | { lo: number; hi: number };
  scenarios: string;
}

export interface TallowLab {
  split: string;
  nights: number;
  rows: TallowRow[];
  vsScripted: Estimate; // aggregate paired difference in (Tallow - Keeper) score, BC+PPO minus scripted
  vsInit: Estimate; // aggregate paired difference, BC+PPO minus its own BC start
  failedCases: string[]; // scenario cases no BC+PPO run passed
  createdUtc: string;
}

const est = (o: Json, base: (string | number)[], ciKey = "iqm_ci95"): Estimate => ({
  point: num(o, [...base, "iqm"]),
  ci: pair(o, [...base, ciKey]),
});

const range = (xs: number[]) => ({ lo: Math.min(...xs), hi: Math.max(...xs) });

export function tallowLab(r: Json): TallowLab {
  const runs = list(r, ["runs"]);
  const inits = list(r, ["init_runs"]);
  const passed = (o: Json) => `${num(o, ["scenarios", "n_passed"])}/${num(o, ["scenarios", "n_cases"])}`;
  const passRange = (xs: Json[]) => {
    const p = xs.map((o) => num(o, ["scenarios", "n_passed"]));
    const n = num(xs[0], ["scenarios", "n_cases"]);
    const { lo, hi } = range(p);
    return lo === hi ? `${lo}/${n}` : `${lo}–${hi}/${n}`;
  };
  const base = (key: string, label: string, note: string): TallowRow => ({
    label,
    note,
    score: est(r, ["baselines", key, "metrics", "tallow_score"]),
    diff: est(r, ["baselines", key, "metrics", "diff"]),
    winRate: num(r, ["baselines", key, "win_rate"]),
    scenarios: passed(get(r, ["baselines", key])),
  });
  const caseNames = Object.keys(get(r, ["baselines", "scripted", "scenarios", "cases"]) as Record<string, unknown>);
  const failedCases = caseNames.filter((c) => runs.every((run) => get(run, ["scenarios", "cases", c, "passed"]) !== true));
  return {
    split: String(get(r, ["split"])),
    nights: num(r, ["nights"]),
    createdUtc: String(get(r, ["created_utc"])),
    rows: [
      base("scripted", "Hand-written brain", "the scripted reference"),
      {
        label: "Behaviour cloning only",
        note: `${inits.length} seeds, range`,
        score: range(inits.map((o) => num(o, ["metrics", "tallow_score", "iqm"]))),
        diff: range(inits.map((o) => num(o, ["metrics", "diff", "iqm"]))),
        winRate: range(inits.map((o) => num(o, ["win_rate"]))),
        scenarios: passRange(inits),
      },
      {
        label: "BC + PPO",
        note: `${num(r, ["aggregate", "n_runs"])} seeds, pooled`,
        score: est(r, ["aggregate", "metrics", "tallow_score"], "iqm_ci95_stratified"),
        diff: est(r, ["aggregate", "metrics", "diff"], "iqm_ci95_stratified"),
        winRate: num(r, ["aggregate", "win_rate"]),
        scenarios: passRange(runs),
      },
      base("random", "Random actions", "a floor"),
    ],
    vsScripted: { point: num(r, ["aggregate", "paired_vs_scripted", "diff", "mean_diff"]), ci: pair(r, ["aggregate", "paired_vs_scripted", "diff", "mean_diff_ci95"]) },
    vsInit: { point: num(r, ["aggregate_paired_vs_init", "diff", "mean_diff"]), ci: pair(r, ["aggregate_paired_vs_init", "diff", "mean_diff_ci95"]) },
    failedCases,
  };
}
