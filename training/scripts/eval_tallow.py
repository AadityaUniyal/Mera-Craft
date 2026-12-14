"""Evaluate trained Tallow runs against the baselines (GAME_PLAN.md §7.3, §7.5).

    python training/scripts/eval_tallow.py --runs "runs/tallow/seed*/best.json" \\
        [--split validation|test] [--nights N] [--districts 1] \\
        [--out eval/results.json] [--baselines scripted,random] [--workers 8] \\
        [--init-runs "runs/tallow/bc_seed*/bc.json"]

For every run (one weight file per training seed) and every baseline it plays
the same fixed list of nights (the first N seeds of the split; Keeper eps cycles
0, 20, 40 by night index) and the scenario suite on the same case seeds, then
writes results.json with per-night summaries (mean and IQM with 95% percentile
bootstrap CIs), paired per-seed differences against the scripted baseline, win
rates, the stratified-bootstrap aggregate over runs, scenario pass/fail, and each
run's training meta from its weight file.

With --init-runs (one warm-start weight file per run, matched by sorted order,
e.g. the behaviour-cloned policies PPO started from), those are evaluated too
and every run gets `paired_vs_init`: per-seed differences against its own
starting point, so PPO's gain over imitation is measured, not assumed.

HONESTY RULE: the numbers in results.json only ever come from this script.
Never edit them by hand; rerun the script. `--runs` patterns are expanded with
glob relative to the current directory, then relative to the repository root.
If no run matches, only the baselines are evaluated.
"""

from __future__ import annotations

import argparse
import glob
import json
import multiprocessing as mp
import platform
import subprocess
import sys
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Dict, List, Optional, Sequence, Tuple

import numpy as np

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "training"))

from lanternfall.v2 import evaluate as ev  # noqa: E402
from lanternfall.v2 import scenarios as sc  # noqa: E402

SCHEMA_VERSION = 1
N_BOOT = 2000
BOOT_SEED = 0
ALPHA = 0.05
# Metrics compared seed by seed against the scripted baseline.
PAIRED = ("tallow_score", "diff", "win", "tallow_lit_at_dawn", "embers_lost_to_shades")
# Columns of the printed summary table.
TABLE = ("tallow_score", "keeper_score", "diff", "win", "tallow_lit_at_dawn", "embers_lost_to_shades", "deposits", "douses")

Spec = Tuple[str, Optional[str]]  # ("scripted" | "random" | "net", weight path or None)


# ---- jobs (module level so worker processes can run them) --------------------
def make_policy(spec: Spec) -> ev.Policy:
    kind, path = spec
    if kind == "scripted":
        return ev.ScriptedPolicy()
    if kind == "random":
        return ev.RandomPolicy()
    if kind == "net":
        return ev.NetPolicy(path, greedy=True)
    raise ValueError(f"unknown policy kind {kind!r}")


def job(task: Tuple) -> Tuple:
    """("nights", key, spec, plan_chunk, offset, districts) or ("case", key, spec, case_name, split, n_seeds)."""
    kind, key, spec = task[0], task[1], task[2]
    if spec[0] == "net" and mp.current_process().name != "MainProcess":
        import torch

        torch.set_num_threads(1)  # one thread per worker; the pool provides the parallelism
    policy = make_policy(spec)
    if kind == "nights":
        _, _, _, chunk, offset, districts = task
        return (kind, key, offset, [ev.play_night(p["map_seed"], policy, p["keeper_eps"], districts) for p in chunk])
    _, _, _, name, split, n_seeds = task
    rates = sc.case_success_rates(policy, split, n_seeds, [sc.CASES_BY_NAME[name]])
    return (kind, key, name, rates[name])


def run_all(specs: Dict[str, Spec], plan: List[Dict[str, int]], districts: int, split: str, n_case_seeds: int, workers: int):
    """Per-night rows and scenario success rates for every policy key."""
    chunk = max(1, -(-len(plan) // max(1, workers * 2)))
    tasks: List[Tuple] = []
    for key, spec in specs.items():
        for off in range(0, len(plan), chunk):
            tasks.append(("nights", key, spec, plan[off : off + chunk], off, districts))
        for case in sc.CASES:
            tasks.append(("case", key, spec, case.name, split, n_case_seeds))
    if workers > 1:
        with mp.get_context("spawn").Pool(workers) as pool:
            results = list(pool.imap_unordered(job, tasks))
    else:
        results = [job(t) for t in tasks]
    nights: Dict[str, Dict[int, List[dict]]] = {k: {} for k in specs}
    cases: Dict[str, Dict[str, dict]] = {k: {} for k in specs}
    for r in results:
        if r[0] == "nights":
            nights[r[1]][r[2]] = r[3]
        else:
            cases[r[1]][r[2]] = r[3]
    rows = {k: [row for off in sorted(v) for row in v[off]] for k, v in nights.items()}
    arrays = {k: {m: np.array([row[m] for row in rs], dtype=np.float64) for m in ev.METRICS} for k, rs in rows.items()}
    ordered_cases = {k: {c.name: v[c.name] for c in sc.CASES} for k, v in cases.items()}
    return arrays, ordered_cases


# ---- report building ---------------------------------------------------------
def git_commit() -> Optional[str]:
    try:
        out = subprocess.run(["git", "rev-parse", "HEAD"], cwd=ROOT, capture_output=True, text=True, timeout=10)
        return out.stdout.strip() if out.returncode == 0 and out.stdout.strip() else None
    except (OSError, subprocess.SubprocessError):
        return None


def summaries(arr: Dict[str, np.ndarray]) -> Dict[str, dict]:
    return {m: ev.summarize(arr[m], N_BOOT, BOOT_SEED, ALPHA) for m in ev.METRICS}


def paired(arr: Dict[str, np.ndarray], ref: Dict[str, np.ndarray]) -> Dict[str, dict]:
    """Per-seed differences arr - ref for the PAIRED metrics."""
    out = {}
    for m in PAIRED:
        mean = ev.paired_diff_ci(arr[m], ref[m], "mean", N_BOOT, BOOT_SEED, ALPHA)
        q = ev.bootstrap_ci(arr[m] - ref[m], "iqm", N_BOOT, BOOT_SEED, ALPHA)
        out[m] = {
            "mean_diff": mean["point"],
            "mean_diff_ci95": [mean["lo"], mean["hi"]],
            "iqm_diff": q["point"],
            "iqm_diff_ci95": [q["lo"], q["hi"]],
            "frac_better": mean["frac_better"],
            "frac_worse": mean["frac_worse"],
            "ci_excludes_zero": bool(mean["lo"] > 0 or mean["hi"] < 0),
        }
    return out


def suite_report(rates: Dict[str, dict], base: Dict[str, dict]) -> Dict[str, object]:
    rows = {}
    for case in sc.CASES:
        r, b = rates[case.name]["rate"], base[case.name]["rate"]
        rows[case.name] = {
            "policy_rate": r,
            "scripted_rate": b,
            "abs_threshold": case.abs_threshold,
            "n_seeds": rates[case.name]["n"],
            "passed": sc.passes(r, b, case.abs_threshold),
        }
    n_pass = sum(1 for v in rows.values() if v["passed"])
    return {"cases": rows, "n_cases": len(rows), "n_passed": n_pass, "all_passed": n_pass == len(rows)}


def load_meta(path: str) -> Dict[str, object]:
    doc = json.loads(Path(path).read_text(encoding="utf-8"))
    return {"arch": doc.get("arch"), "format_version": doc.get("version"), "meta": doc.get("meta", {})}


def expand_runs(patterns: Sequence[str]) -> List[str]:
    found: List[str] = []
    for pat in patterns:
        hits = sorted(glob.glob(pat))
        if not hits and not Path(pat).is_absolute():
            hits = sorted(glob.glob(str(ROOT / pat)))
        found += [h for h in hits if h not in found]
    return found


def fmt_ci(s: dict, key: str) -> str:
    lo, hi = s[f"{key}_ci95"]
    return f"{s[key]:7.2f} [{lo:6.2f},{hi:6.2f}]"


def print_table(report: Dict[str, object]) -> None:
    print(f"\nTallow evaluation: split={report['split']} nights={report['nights']} districts={report['districts']}")
    print("IQM with 95% percentile bootstrap CI over nights\n")
    entries = [(f"baseline:{k}", v) for k, v in report["baselines"].items()] + [(f"run:{Path(r['path']).parent.name or r['path']}", r) for r in report["runs"]]
    entries += [(f"init:{Path(r['path']).parent.name or r['path']}", r) for r in report.get("init_runs", [])]
    if report["aggregate"] is not None:
        entries.append(("aggregate(runs)", report["aggregate"]))
    width = max(len(n) for n, _ in entries) + 2
    for m in TABLE:
        print(f"  {m}")
        for name, e in entries:
            s = e["metrics"][m]
            if "iqm_ci95" in s:
                print(f"    {name:<{width}} iqm {fmt_ci(s, 'iqm')}   mean {fmt_ci(s, 'mean')}")
            else:
                print(f"    {name:<{width}} iqm {s['iqm']:7.2f} [{s['iqm_ci95_stratified'][0]:6.2f},{s['iqm_ci95_stratified'][1]:6.2f}] (stratified)")
    print("\n  win rate / draw rate")
    for name, e in entries:
        print(f"    {name:<{width}} {e['win_rate']:.3f} / {e['draw_rate']:.3f}")
    print("\n  paired vs scripted (mean per-seed difference, 95% CI)")
    for name, e in entries:
        p = e.get("paired_vs_scripted")
        if not p:
            continue
        d, w = p["diff"], p["win"]
        print(
            f"    {name:<{width}} diff {d['mean_diff']:+7.2f} [{d['mean_diff_ci95'][0]:+.2f},{d['mean_diff_ci95'][1]:+.2f}]"
            f"   win {w['mean_diff']:+.3f} [{w['mean_diff_ci95'][0]:+.3f},{w['mean_diff_ci95'][1]:+.3f}]"
        )
    if report.get("aggregate_paired_vs_init"):
        d = report["aggregate_paired_vs_init"]["diff"]
        t = report["aggregate_paired_vs_init"]["tallow_score"]
        print(f"\n  runs vs their warm start (stratified): diff {d['mean_diff']:+.2f} [{d['mean_diff_ci95'][0]:+.2f},{d['mean_diff_ci95'][1]:+.2f}]"
              f"   tallow_score {t['mean_diff']:+.2f} [{t['mean_diff_ci95'][0]:+.2f},{t['mean_diff_ci95'][1]:+.2f}]")
    print("\n  scenario suite (success rate; * = pass)")
    names = [n for n, e in entries if "scenarios" in e]
    print("    " + f"{'case':<22}" + "".join(f"{n[-18:]:>20}" for n in names))
    for case in sc.CASES:
        cells = []
        for _, e in entries:
            if "scenarios" not in e:
                continue
            c = e["scenarios"]["cases"][case.name]
            cells.append(f"{c['policy_rate']:.2f}{'*' if c['passed'] else ' '}".rjust(20))
        print(f"    {case.name:<22}" + "".join(cells))
    for name, e in entries:
        if "scenarios" in e:
            print(f"    {name}: {e['scenarios']['n_passed']}/{e['scenarios']['n_cases']} passed")


def main(argv: Optional[Sequence[str]] = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--runs", nargs="*", default=["runs/tallow/seed*/best.json"], help="glob(s) of exported weight files, one per training seed")
    ap.add_argument("--split", choices=("validation", "test"), default="validation")
    ap.add_argument("--nights", type=int, default=None, help="default 200 for validation, 1000 for test")
    ap.add_argument("--districts", type=int, default=1)
    ap.add_argument("--out", default=str(ROOT / "eval" / "results.json"))
    ap.add_argument("--baselines", default="scripted,random", help="comma list from scripted,random; scripted is always included")
    ap.add_argument("--case-seeds", type=int, default=sc.CASE_SEEDS, help="seeds per scenario case (pre-registered: 50)")
    ap.add_argument("--init-runs", nargs="*", default=[], help="glob(s) of each run's warm-start weights, same sorted order as --runs")
    ap.add_argument("--workers", type=int, default=1, help="worker processes (1 = run inline)")
    args = ap.parse_args(argv)

    nights = args.nights if args.nights is not None else (200 if args.split == "validation" else 1000)
    plan = ev.night_plan(args.split, nights)
    baselines = [b.strip() for b in args.baselines.split(",") if b.strip()]
    for b in baselines:
        assert b in ("scripted", "random"), f"unknown baseline {b!r}"
    if "scripted" not in baselines:
        baselines.insert(0, "scripted")  # the reference for paired differences and the scenario rule
    run_paths = expand_runs(args.runs)
    init_paths = expand_runs(args.init_runs) if args.init_runs else []
    assert not init_paths or len(init_paths) == len(run_paths), f"{len(init_paths)} init files for {len(run_paths)} runs"

    specs: Dict[str, Spec] = {f"baseline:{b}": (b, None) for b in baselines}
    specs.update({f"run:{i}": ("net", p) for i, p in enumerate(run_paths)})
    specs.update({f"init:{i}": ("net", p) for i, p in enumerate(init_paths)})
    print(f"evaluating {len(run_paths)} run(s) and baselines {baselines} on {nights} {args.split} nights, {len(sc.CASES)} cases", flush=True)
    t0 = time.perf_counter()
    arrays, cases = run_all(specs, plan, args.districts, args.split, args.case_seeds, args.workers)
    elapsed = time.perf_counter() - t0

    ref = arrays["baseline:scripted"]
    ref_cases = cases["baseline:scripted"]

    def entry(key: str) -> Dict[str, object]:
        arr = arrays[key]
        e: Dict[str, object] = {
            "metrics": summaries(arr),
            "win_rate": float(arr["win"].mean()),
            "draw_rate": float(arr["draw"].mean()),
            "scenarios": suite_report(cases[key], ref_cases),
        }
        if key != "baseline:scripted":
            e["paired_vs_scripted"] = paired(arr, ref)
        return e

    report: Dict[str, object] = {
        "schema_version": SCHEMA_VERSION,
        "created_utc": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "git_commit": git_commit(),
        "python": platform.python_version(),
        "split": args.split,
        "nights": nights,
        "districts": args.districts,
        "map_seeds": [plan[0]["map_seed"], plan[-1]["map_seed"]],
        "keeper_eps": {"cycle": list(ev.KEEPER_EPS_CYCLE), "rule": "night k (0-based) uses cycle[k % 3]"},
        "tallow": {"lighter": ev.TALLOW, "team": 1, "keeper_lighter": ev.KEEPER, "keeper_team": 0},
        "statistics": {
            "iqm": "scipy.stats.trim_mean(x, 0.25) (rliable's IQM)",
            "ci": "percentile bootstrap over nights, numpy Generator(PCG64(seed))",
            "paired": "per-seed differences vs the scripted baseline on identical map seeds and keeper eps; bootstrap resamples seeds",
            "aggregate": "pooled nights of all runs; stratified bootstrap resampling nights within each run (runs = strata)",
            "n_boot": N_BOOT,
            "seed": BOOT_SEED,
            "alpha": ALPHA,
        },
        "scenario_rule": {
            "rule": f"pass if rate >= scripted_rate - {sc.PASS_TOLERANCE} or rate >= abs_threshold",
            "tolerance": sc.PASS_TOLERANCE,
            "seeds_per_case": args.case_seeds,
            "cases": {c.name: {"description": c.description, "horizon": c.horizon, "abs_threshold": c.abs_threshold} for c in sc.CASES},
        },
        "baselines": {b: entry(f"baseline:{b}") for b in baselines},
        "runs": [],
        "aggregate": None,
        "init_runs": [],
        "aggregate_paired_vs_init": None,
        "elapsed_seconds": round(elapsed, 1),
    }
    for i, p in enumerate(run_paths):
        e = entry(f"run:{i}")
        try:
            rel = str(Path(p).resolve().relative_to(ROOT)).replace("\\", "/")
        except ValueError:
            rel = p.replace("\\", "/")
        if init_paths:
            e["paired_vs_init"] = paired(arrays[f"run:{i}"], arrays[f"init:{i}"])
        report["runs"].append({"path": rel, "training": load_meta(p), **e})
    for i, p in enumerate(init_paths):
        e = entry(f"init:{i}")
        report["init_runs"].append({"path": str(Path(p).resolve().relative_to(ROOT)).replace("\\", "/") if Path(p).resolve().is_relative_to(ROOT) else p, "training": load_meta(p), **e})

    if run_paths:
        keys = [f"run:{i}" for i in range(len(run_paths))]
        agg_metrics = {}
        for m in ev.METRICS:
            q = ev.stratified_bootstrap_ci([arrays[k][m] for k in keys], "iqm", N_BOOT, BOOT_SEED, ALPHA)
            mu = ev.stratified_bootstrap_ci([arrays[k][m] for k in keys], "mean", N_BOOT, BOOT_SEED, ALPHA)
            agg_metrics[m] = {
                "iqm": q["point"],
                "iqm_ci95_stratified": [q["lo"], q["hi"]],
                "mean": mu["point"],
                "mean_ci95_stratified": [mu["lo"], mu["hi"]],
                "per_run_iqm": [ev.iqm(arrays[k][m]) for k in keys],
            }
        agg_paired = {}
        for m in PAIRED:
            d = ev.stratified_bootstrap_ci([arrays[k][m] - ref[m] for k in keys], "mean", N_BOOT, BOOT_SEED, ALPHA)
            agg_paired[m] = {
                "mean_diff": d["point"],
                "mean_diff_ci95": [d["lo"], d["hi"]],
                "ci_method": "stratified bootstrap over nights within runs",
                "ci_excludes_zero": bool(d["lo"] > 0 or d["hi"] < 0),
            }
        if init_paths:
            agg_init = {}
            for m in PAIRED:
                d = ev.stratified_bootstrap_ci([arrays[f"run:{i}"][m] - arrays[f"init:{i}"][m] for i in range(len(keys))], "mean", N_BOOT, BOOT_SEED, ALPHA)
                agg_init[m] = {
                    "mean_diff": d["point"],
                    "mean_diff_ci95": [d["lo"], d["hi"]],
                    "ci_method": "stratified bootstrap over nights within runs",
                    "ci_excludes_zero": bool(d["lo"] > 0 or d["hi"] < 0),
                }
            report["aggregate_paired_vs_init"] = agg_init
        wins = [float(arrays[k]["win"].mean()) for k in keys]
        report["aggregate"] = {
            "n_runs": len(keys),
            "metrics": agg_metrics,
            "win_rate": float(np.mean(wins)),
            "draw_rate": float(np.mean([arrays[k]["draw"].mean() for k in keys])),
            "per_run_win_rate": wins,
            "paired_vs_scripted": agg_paired,
            "scenarios_all_passed_per_run": [r["scenarios"]["all_passed"] for r in report["runs"]],
            "median_run_by_diff_iqm": report["runs"][int(np.argsort([ev.iqm(arrays[k]["diff"]) for k in keys])[(len(keys) - 1) // 2])]["path"],
        }

    out = Path(args.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
    print_table(report)
    print(f"\nwrote {out} in {elapsed:.0f} s")
    return 0


if __name__ == "__main__":
    sys.exit(main())
