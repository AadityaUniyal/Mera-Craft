"""Does the shipped Shade brain play as well with the portable sampler as with torch's? (Phase 6.2b)

    cd training
    python scripts/check_shade_sampler.py --nights 1000 --workers 8

The test numbers on /lab come from mappo.NetShades, which samples with torch.multinomial. The browser
samples the same softmax with a different random stream (portable.SampledShades). Both should give
the same Shade results up to noise. This plays the shipped weights (apps/web/public/models) both ways
on the same *validation* nights (the test split stays untouched), with the eval_shades.py night plan
for the train Keeper population, and writes eval/shade_sampler_check.json:
mean [95% CI] per sampler and the paired difference on identical nights.
"""

from __future__ import annotations

import argparse
import json
import sys
import time
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path
from typing import Dict, List, Tuple

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "training"))
sys.path.insert(0, str(ROOT / "training" / "scripts"))

import numpy as np  # noqa: E402

from lanternfall.v2 import evaluate as ev  # noqa: E402
from lanternfall.v2.shade_env import NIGHT_METRICS, POPULATIONS, play_night  # noqa: E402

MODELS = ROOT / "apps" / "web" / "public" / "models"
N_BOOT, BOOT_SEED, ALPHA = 2000, 0, 0.05
METRICS = ("shade_reward", "embers_caught", "catches", "drains", "keeper_scores")
_NET = {}


def _job(task: Tuple[str, str, List[Tuple[int, str, int]]]) -> Tuple[str, List[Dict[str, float]]]:
    sampler, path, nights = task
    import torch

    from lanternfall.v2.mappo import NetShades
    from lanternfall.v2.model import load_weights
    from lanternfall.v2.portable import SampledShades

    torch.set_num_threads(1)
    if path not in _NET:
        _NET[path] = load_weights(path).eval()
    net = _NET[path]
    members = {m.name: m for m in POPULATIONS["train"]}
    rows = []
    for seed, name, eps in nights:
        ctrl = NetShades(net, seed) if sampler == "torch" else SampledShades(net, seed)
        rows.append(play_night(ctrl, seed, members[name], eps))
    return sampler, rows


def main() -> int:
    from eval_shades import plan

    ap = argparse.ArgumentParser()
    ap.add_argument("--nights", type=int, default=1000)
    ap.add_argument("--workers", type=int, default=8)
    ap.add_argument("--chunk", type=int, default=25)
    ap.add_argument("--out", default=str(ROOT / "eval" / "shade_sampler_check.json"))
    a = ap.parse_args()

    man = json.loads((MODELS / "manifest.json").read_text(encoding="utf-8"))
    entry = next(b for b in man["brains"] if b["character"] == "shades")
    path = str(MODELS / entry["file"])
    nights = plan("validation", a.nights, "train")
    tasks = [(s, path, nights[i:i + a.chunk]) for s in ("torch", "portable") for i in range(0, a.nights, a.chunk)]
    t0 = time.perf_counter()
    out: Dict[str, List[Dict[str, float]]] = {"torch": [], "portable": []}
    with ProcessPoolExecutor(max_workers=a.workers) as pool:
        for sampler, rows in pool.map(_job, tasks, chunksize=1):  # task order, so nights stay in plan order
            out[sampler] += rows
    arr = {s: {m: np.array([r[m] for r in rows], dtype=np.float64) for m in NIGHT_METRICS} for s, rows in out.items()}
    report = {
        "brain": entry["id"],
        "sha256": entry["sha256"],
        "split": "validation",
        "population": "train",
        "nights": a.nights,
        "map_seeds": [nights[0][0], nights[-1][0]],
        "statistics": {"ci": "percentile bootstrap over nights", "n_boot": N_BOOT, "seed": BOOT_SEED, "alpha": ALPHA},
        "samplers": {s: {m: ev.summarize(arr[s][m], N_BOOT, BOOT_SEED, ALPHA) for m in METRICS} for s in arr},
        "paired_portable_minus_torch": {},
        "elapsed_seconds": None,
    }
    for m in METRICS:
        d = ev.paired_diff_ci(arr["portable"][m], arr["torch"][m], "mean", N_BOOT, BOOT_SEED, ALPHA)
        report["paired_portable_minus_torch"][m] = {"mean_diff": d["point"], "mean_diff_ci95": [d["lo"], d["hi"]],
                                                    "ci_includes_zero": bool(d["lo"] <= 0 <= d["hi"])}
    report["elapsed_seconds"] = round(time.perf_counter() - t0, 1)
    Path(a.out).write_text(json.dumps(report, indent=1) + "\n", encoding="utf-8", newline="\n")
    for s in ("torch", "portable"):
        r = report["samplers"][s]["shade_reward"]
        print(f"{s:<9} shade reward {r['mean']:.3f} [{r['mean_ci95'][0]:.3f}, {r['mean_ci95'][1]:.3f}]")
    for m, d in report["paired_portable_minus_torch"].items():
        print(f"portable - torch {m}: {d['mean_diff']:+.3f} [{d['mean_diff_ci95'][0]:+.3f}, {d['mean_diff_ci95'][1]:+.3f}]")
    print(f"wrote {a.out} in {report['elapsed_seconds']:.0f} s")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
