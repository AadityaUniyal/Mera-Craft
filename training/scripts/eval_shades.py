"""Evaluate Shade-team policies and write eval/shades_results.json (Week 5).

    cd training
    python scripts/eval_shades.py --central "runs/shades/central_seed*/best.json" \\
        --local "runs/shades/local_seed*/best.json" --split test --nights 300 --workers 8

Protocol (fixed before the test run):
* Maps: the first `--nights` seeds of the split. Night j uses population member
  members[j % len(members)] as lighter 1 and Keeper epsilon (0, 20, 40)[(j // len(members)) % 3] for
  lighter 0, so every member meets every epsilon.
* Two Keeper populations, on the same maps: `train` (the members Shades trained against) and `heldout`
  (scripted epsilons and Tallow nets from training seeds never seen in Shade training).
* Policies: the scripted Shade team and random Shades as baselines; every run given by --central
  (MAPPO, centralised critic), --local (ablation, decentralised critic) and --bc (their behaviour-cloned
  warm starts). Trained Shades sample
  their actions with a generator seeded from the map seed (mappo.NetShades), so every number is
  deterministic.
* Primary metric: Shade reward per night (the training objective: embers taken from caught
  Keepers + 0.5 per drain). Also reported: embers caught, catches, drains, the Keepers' total score
  (lower is better for Shades) and lanterns lit at dawn.
* Statistics as in eval_tallow.py: mean and IQM with 95% percentile bootstrap CIs (2000 resamples,
  seed 0); per-run paired differences against the scripted Shades on identical nights; per method,
  the per-night mean over its runs, paired against the scripted Shades and against the other method.

HONESTY RULE: the numbers in shades_results.json only ever come from this script.
"""

from __future__ import annotations

import argparse
import glob
import hashlib
import json
import platform
import subprocess
import sys
import time
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path
from typing import Dict, List, Optional, Sequence, Tuple

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "training"))

import numpy as np  # noqa: E402

from lanternfall.v2 import evaluate as ev  # noqa: E402
from lanternfall.v2.shade_env import NIGHT_METRICS, POPULATIONS, RandomShades, ScriptedShades, check_population, play_night  # noqa: E402
from lanternfall.v2.sim import SPEC  # noqa: E402

EPS_CYCLE = (0, 20, 40)
N_BOOT, BOOT_SEED, ALPHA = 2000, 0, 0.05
METRICS = tuple(m for m in NIGHT_METRICS if m != "decisions")
PAIRED = ("shade_reward", "embers_caught", "catches", "drains", "keeper_scores")
_NETS: Dict[str, object] = {}


def plan(split: str, nights: int, population: str) -> List[Tuple[int, str, int]]:
    lo, hi = SPEC["seeds"][split]
    members = POPULATIONS[population]
    assert nights <= hi - lo + 1
    return [(lo + j, members[j % len(members)].name, EPS_CYCLE[(j // len(members)) % len(EPS_CYCLE)]) for j in range(nights)]


def _job(task: Tuple[str, str, str, List[Tuple[int, str, int]]]) -> Tuple[str, str, List[Dict[str, float]]]:
    key, spec, population, nights = task
    import torch

    torch.set_num_threads(1)
    members = {m.name: m for m in POPULATIONS[population]}
    rows = []
    for seed, name, eps in nights:
        if spec == "scripted":
            ctrl = ScriptedShades(seed)
        elif spec == "random":
            ctrl = RandomShades(seed)
        else:
            from lanternfall.v2.mappo import NetShades
            from lanternfall.v2.model import load_weights

            net = _NETS.get(spec)
            if net is None:
                net = load_weights(spec)
                net.eval()
                _NETS[spec] = net
            ctrl = NetShades(net, seed)
        rows.append(play_night(ctrl, seed, members[name], eps))
    return key, population, rows


def sha256(path: str) -> str:
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


def git_commit() -> Optional[str]:
    try:
        out = subprocess.run(["git", "rev-parse", "HEAD"], cwd=ROOT, capture_output=True, text=True, timeout=10)
        return out.stdout.strip() if out.returncode == 0 and out.stdout.strip() else None
    except (OSError, subprocess.SubprocessError):
        return None


def expand(patterns: Sequence[str]) -> List[str]:
    paths: List[str] = []
    for p in patterns:
        hits = sorted(glob.glob(p)) or sorted(glob.glob(str(ROOT / "training" / p)))
        if not hits:
            raise SystemExit(f"no files match {p!r}")
        paths += hits
    return paths


def summaries(arr: Dict[str, np.ndarray]) -> Dict[str, dict]:
    return {m: ev.summarize(arr[m], N_BOOT, BOOT_SEED, ALPHA) for m in METRICS}


def paired(a: Dict[str, np.ndarray], b: Dict[str, np.ndarray]) -> Dict[str, dict]:
    out = {}
    for m in PAIRED:
        d = ev.paired_diff_ci(a[m], b[m], "mean", N_BOOT, BOOT_SEED, ALPHA)
        out[m] = {"mean_diff": d["point"], "mean_diff_ci95": [d["lo"], d["hi"]], "frac_better": d["frac_better"],
                  "frac_worse": d["frac_worse"], "ci_excludes_zero": bool(d["lo"] > 0 or d["hi"] < 0)}
    return out


def ratio(arr: Dict[str, np.ndarray]) -> Optional[float]:
    c = float(arr["catches"].sum())
    return float(arr["embers_caught"].sum()) / c if c else None


def main(argv: Optional[Sequence[str]] = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--central", nargs="*", default=[], help="glob(s) of MAPPO (central critic) runs' best.json")
    ap.add_argument("--local", nargs="*", default=[], help="glob(s) of decentralised-critic runs' best.json")
    ap.add_argument("--bc", nargs="*", default=[], help="glob(s) of the behaviour-cloned warm starts' bc.json")
    ap.add_argument("--split", choices=("validation", "test"), default="validation")
    ap.add_argument("--nights", type=int, default=300, help="nights per Keeper population")
    ap.add_argument("--populations", default="train,heldout")
    ap.add_argument("--out", default=str(ROOT / "eval" / "shades_results.json"))
    ap.add_argument("--workers", type=int, default=8)
    ap.add_argument("--chunk", type=int, default=25)
    a = ap.parse_args(argv)

    pops = a.populations.split(",")
    for p in pops:
        check_population(POPULATIONS[p])
    runs = {"central": expand(a.central), "local": expand(a.local), "bc": expand(a.bc)}
    specs: Dict[str, str] = {"baseline:scripted": "scripted", "baseline:random": "random"}
    for method, paths in runs.items():
        for i, path in enumerate(paths):
            specs[f"{method}:{i}"] = path
    t0 = time.perf_counter()
    plans = {p: plan(a.split, a.nights, p) for p in pops}
    tasks = [(key, spec, p, plans[p][s:s + a.chunk]) for key, spec in specs.items() for p in pops
             for s in range(0, a.nights, a.chunk)]
    print(f"{len(specs)} policies x {len(pops)} populations x {a.nights} {a.split} nights, {len(tasks)} jobs", flush=True)
    rows: Dict[Tuple[str, str], List[List[Dict[str, float]]]] = {}
    order = {id(t): j for j, t in enumerate(tasks)}
    results: List[Optional[Tuple[str, str, List[Dict[str, float]]]]] = [None] * len(tasks)
    with ProcessPoolExecutor(max_workers=a.workers) as pool:
        for j, res in enumerate(pool.map(_job, tasks, chunksize=1)):
            results[j] = res
            if (j + 1) % 20 == 0:
                print(f"  {j + 1}/{len(tasks)} jobs in {time.perf_counter() - t0:.0f} s", flush=True)
    del order
    for key, p, r in results:  # results come back in task order, so nights stay in plan order
        rows.setdefault((key, p), []).append(r)
    arrs = {kp: {m: np.array([row[m] for chunk in v for row in chunk], dtype=np.float64) for m in NIGHT_METRICS}
            for kp, v in rows.items()}

    report: Dict[str, object] = {
        "schema_version": 1,
        "created_utc": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "git_commit": git_commit(),
        "python": platform.python_version(),
        "split": a.split,
        "nights_per_population": a.nights,
        "map_seeds": [SPEC["seeds"][a.split][0], SPEC["seeds"][a.split][0] + a.nights - 1],
        "keeper_eps_cycle": list(EPS_CYCLE),
        "night_rule": "night j: member = members[j % len(members)], lighter-0 eps = cycle[(j // len(members)) % 3]",
        "populations": {p: [m.name for m in POPULATIONS[p]] for p in pops},
        "shade_actions": "sampled from the policy, generator seeded from the map seed (mappo.NetShades)",
        "statistics": {"ci": "percentile bootstrap over nights", "n_boot": N_BOOT, "seed": BOOT_SEED, "alpha": ALPHA,
                       "method_aggregate": "per-night mean over the method's runs, then paired over nights"},
        "runs": {method: [{"key": f"{method}:{i}", "path": str(Path(p).resolve().relative_to(ROOT)).replace("\\", "/"),
                           "sha256": sha256(p)} for i, p in enumerate(paths)] for method, paths in runs.items()},
        "results": {},
    }
    for p in pops:
        base = arrs[("baseline:scripted", p)]
        block: Dict[str, object] = {"policies": {}, "methods": {}}
        for key in specs:
            arr = arrs[(key, p)]
            entry = {"summary": summaries(arr), "embers_per_catch": ratio(arr)}
            if key != "baseline:scripted":
                entry["paired_vs_scripted"] = paired(arr, base)
            block["policies"][key] = entry
        method_means = {}
        for method, paths in runs.items():
            if not paths:
                continue
            mm = {m: np.mean([arrs[(f"{method}:{i}", p)][m] for i in range(len(paths))], axis=0) for m in NIGHT_METRICS}
            method_means[method] = mm
            block["methods"][method] = {"n_runs": len(paths), "summary": summaries(mm), "paired_vs_scripted": paired(mm, base),
                                        "per_run_mean_shade_reward": [float(arrs[(f"{method}:{i}", p)]["shade_reward"].mean())
                                                                      for i in range(len(paths))]}
        for x, y in (("central", "local"), ("central", "bc"), ("local", "bc")):
            if x in method_means and y in method_means:
                block[f"{x}_vs_{y}"] = paired(method_means[x], method_means[y])
        report["results"][p] = block
    report["elapsed_seconds"] = round(time.perf_counter() - t0, 1)
    out = Path(a.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(report, indent=1) + "\n", encoding="utf-8", newline="\n")

    for p in pops:
        blk = report["results"][p]
        print(f"\nKeeper population: {p}  ({a.nights} {a.split} nights; mean [95% CI])")
        for key, e in blk["policies"].items():
            s = e["summary"]
            line = "  ".join(f"{m} {s[m]['mean']:.2f} [{s[m]['mean_ci95'][0]:.2f}, {s[m]['mean_ci95'][1]:.2f}]"
                             for m in ("shade_reward", "embers_caught", "catches", "keeper_scores"))
            epc = e["embers_per_catch"]
            print(f"  {key:<20} {line}  embers/catch {epc:.2f}" if epc is not None else f"  {key:<20} {line}")
        for method, mb in blk["methods"].items():
            d = mb["paired_vs_scripted"]["shade_reward"]
            print(f"  method {method} ({mb['n_runs']} runs): shade reward vs scripted {d['mean_diff']:+.3f} "
                  f"[{d['mean_diff_ci95'][0]:+.3f}, {d['mean_diff_ci95'][1]:+.3f}]; per run "
                  + ", ".join(f"{x:.2f}" for x in mb["per_run_mean_shade_reward"]))
        for pair_key in ("central_vs_local", "central_vs_bc", "local_vs_bc"):
            if pair_key in blk:
                d = blk[pair_key]["shade_reward"]
                print(f"  {pair_key.replace('_vs_', ' - ')} shade reward {d['mean_diff']:+.3f} "
                      f"[{d['mean_diff_ci95'][0]:+.3f}, {d['mean_diff_ci95'][1]:+.3f}]")
    print(f"\nwrote {out} in {report['elapsed_seconds']:.0f} s")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
