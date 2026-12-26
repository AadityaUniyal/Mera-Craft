"""Copy trained policy weights into the web app, with a sha256 manifest.

    python training/scripts/export_web_models.py          # copy weights, write the manifest
    python training/scripts/export_web_models.py --check  # the shipped files match the manifest

Which run ships is not chosen by hand: GAME_PLAN.md §7.3 says "we ship the median run, not the best".
- Tallow: eval/results.json (written by eval_tallow.py) names it in aggregate.median_run_by_diff_iqm.
- Shades: from eval/shades_results.json (written by eval_shades.py), the trained method (central or
  local critic) with the higher test Shade reward averaged over both Keeper populations, then that
  method's median run by the same average. The copied file must match the sha256 the evaluation
  recorded for that run.

The training runs are git-ignored, so --check only verifies the committed copies in
apps/web/public/models against the manifest (sizes and hashes). It does not need the runs.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import shutil
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
MODELS = ROOT / "apps" / "web" / "public" / "models"
MANIFEST = MODELS / "manifest.json"
RESULTS = ROOT / "eval" / "results.json"
SHADE_RESULTS = ROOT / "eval" / "shades_results.json"


def sha256(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def tallow_entry() -> dict:
    res = json.loads(RESULTS.read_text(encoding="utf-8"))
    rel = res["aggregate"]["median_run_by_diff_iqm"]
    src = ROOT / rel
    if not src.exists():
        sys.exit(f"missing {rel}: train Tallow first (training/scripts/run_tallow_week4.py)")
    digest = sha256(src)
    run = next(r for r in res["runs"] if r["path"] == rel)
    doc = json.loads(src.read_text(encoding="utf-8"))
    name = "tallow-ppo.json"
    shutil.copyfile(src, MODELS / name)
    return {
        "id": f"tallow-ppo@{digest[:8]}",
        "character": "tallow",
        "role": "lighter",
        "mode": "race",
        "lighter": res["tallow"]["lighter"],
        "file": name,
        "bytes": src.stat().st_size,
        "sha256": digest,
        "n_actions": doc["n_actions"],
        "greedy": True,
        "source": rel,
        "selection": "median run by test diff IQM (eval/results.json aggregate.median_run_by_diff_iqm)",
        "trained_steps": doc["meta"]["step"],
        "test": {
            "split": res["split"],
            "nights": res["nights"],
            "win_rate": run["win_rate"],
            "results_commit": res["git_commit"],
        },
    }


def shade_entry() -> dict:
    res = json.loads(SHADE_RESULTS.read_text(encoding="utf-8"))
    pops = list(res["results"])

    def avg_method(m: str) -> float:
        return sum(res["results"][p]["methods"][m]["summary"]["shade_reward"]["mean"] for p in pops) / len(pops)

    method = max(("central", "local"), key=avg_method)
    per_run = [sum(res["results"][p]["methods"][method]["per_run_mean_shade_reward"][i] for p in pops) / len(pops)
               for i in range(len(res["runs"][method]))]
    order = sorted(range(len(per_run)), key=lambda i: per_run[i])
    i = order[(len(order) - 1) // 2]
    run = res["runs"][method][i]
    src = ROOT / run["path"]
    if not src.exists():
        sys.exit(f"missing {run['path']}: train the Shades first (training/scripts/run_shades_week5.py)")
    digest = sha256(src)
    if digest != run["sha256"]:
        sys.exit(f"{run['path']} changed since eval_shades.py scored it")
    doc = json.loads(src.read_text(encoding="utf-8"))
    name = "shades-ppo.json"
    shutil.copyfile(src, MODELS / name)
    return {
        "id": f"shades-ppo@{digest[:8]}",
        "character": "shades",
        "role": "shade",
        "mode": "race,coop",
        "file": name,
        "bytes": src.stat().st_size,
        "sha256": digest,
        "n_actions": doc["n_actions"],
        "greedy": False,
        "sampler": "portable: Rng(brain_seed(seed, SLOT_SHADES)), inverse CDF (lanternfall/v2/portable.py)",
        "source": run["path"],
        "selection": f"{method} critic (higher mean test Shade reward over populations), median of its "
                     f"{len(per_run)} runs by that mean (eval/shades_results.json)",
        "critic": method,
        "trained_steps": doc["meta"]["step"],
        "test": {
            "split": res["split"],
            "nights": res["nights_per_population"],
            "shade_reward": {p: res["results"][p]["methods"][method]["per_run_mean_shade_reward"][i] for p in pops},
            "scripted_shade_reward": {p: res["results"][p]["policies"]["baseline:scripted"]["summary"]["shade_reward"]["mean"]
                                      for p in pops},
            "results_commit": res["git_commit"],
        },
    }


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--check", action="store_true")
    args = ap.parse_args()
    if args.check:
        man = json.loads(MANIFEST.read_text(encoding="utf-8"))
        bad = []
        for b in man["brains"]:
            p = MODELS / b["file"]
            if not p.exists() or p.stat().st_size != b["bytes"] or sha256(p) != b["sha256"]:
                bad.append(b["file"])
            if b["id"] != f"{b['character']}-ppo@{b['sha256'][:8]}":
                bad.append(f"{b['file']} (id)")
        if bad:
            sys.exit(f"model files do not match the manifest: {', '.join(bad)}")
        print(f"{len(man['brains'])} web model(s) match the manifest")
        return
    MODELS.mkdir(parents=True, exist_ok=True)
    man = {"format": "lanternfall-models", "version": 1, "brains": [tallow_entry(), shade_entry()]}
    MANIFEST.write_text(json.dumps(man, indent=2) + "\n", encoding="utf-8", newline="\n")
    for b in man["brains"]:
        print(f"{b['id']}: {b['source']} -> apps/web/public/models/{b['file']} ({b['bytes'] / 1e6:.2f} MB)")


if __name__ == "__main__":
    main()
