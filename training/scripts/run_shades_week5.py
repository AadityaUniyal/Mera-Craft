"""Week 5 Shade pipeline: behaviour cloning of the scripted Shade team, then MAPPO (centralised critic)
and the decentralised-critic ablation from the same warm start, training seeds 1-3.

    cd training
    python scripts/run_shades_week5.py                       # everything (hours on a laptop CPU)
    python scripts/run_shades_week5.py --seeds 1 --methods central --steps 200000   # a quick look

Protocol, fixed before the runs (docs/TRAINING.md, Week 5):
1. BC data: one night per train map seed 0..BC_NIGHTS-1, behaviour = the scripted Shade team (with its
   own 20% random moves), labels = its noise-free chase move (bc_shades.py), Keepers from the train
   population. Seed s changes only BC's initialisation and batch order. Output: runs/shades/bc_seed{s}/bc.json.
2. For each seed and method (central, local): MAPPO from bc_seed{s} for --steps decisions, lr 1e-4,
   entropy 0.003, 10 critic-only warm-up updates, other settings at mappo.MAPPOConfig defaults. The two
   methods differ only in the critic. Validation every 200k decisions on 27 validation maps (train
   population); best.json maximises mean Shade reward. Output: runs/shades/{method}_seed{s}/.
3. Then, once, on the test split (not run here):
   python scripts/eval_shades.py --central "runs/shades/central_seed*/best.json" \\
       --local "runs/shades/local_seed*/best.json" --bc "runs/shades/bc_seed*/bc.json" \\
       --split test --nights 300 --workers 8
"""

from __future__ import annotations

import argparse
import json
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "training"))

import torch  # noqa: E402

from lanternfall.v2 import bc_shades  # noqa: E402
from lanternfall.v2.bc import train_bc  # noqa: E402
from lanternfall.v2.mappo import MAPPOConfig, train  # noqa: E402
from lanternfall.v2.model import PolicyNet, export_weights  # noqa: E402
from lanternfall.v2.shade_env import SHADE_ACTIONS  # noqa: E402

BC_NIGHTS = 256
BC_EPOCHS = 8


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--methods", nargs="*", default=["central", "local"])
    ap.add_argument("--seeds", type=int, nargs="*", default=[1, 2, 3])
    ap.add_argument("--steps", type=int, default=600_000)
    ap.add_argument("--out", default="runs/shades")
    a = ap.parse_args()
    out = Path(a.out)
    t0 = time.perf_counter()

    todo = [s for s in a.seeds if not (out / f"bc_seed{s}" / "bc.json").exists()]
    if todo:
        X, Y = bc_shades.collect(range(BC_NIGHTS))
        print(f"BC data: {X.shape[0]} samples from {BC_NIGHTS} nights in {time.perf_counter() - t0:.0f} s", flush=True)
        torch.set_num_threads(4)
        for s in todo:
            torch.manual_seed(s)
            net = PolicyNet(SHADE_ACTIONS)
            t = time.perf_counter()
            acc = train_bc(net, X, Y, epochs=BC_EPOCHS, seed=s)
            d = out / f"bc_seed{s}"
            d.mkdir(parents=True, exist_ok=True)
            meta = {"seed": s, "role": "shade", "method": "behaviour cloning of the scripted Shade team",
                    "bc_nights": BC_NIGHTS, "bc_epochs": BC_EPOCHS, **acc}
            (d / "bc.json").write_text(json.dumps(export_weights(net, meta)) + "\n", encoding="utf-8")
            print(f"BC seed {s}: {acc} in {time.perf_counter() - t:.0f} s", flush=True)
        del X, Y

    for s in a.seeds:  # interleave methods so a stopped pipeline still leaves comparable pairs
        for m in a.methods:
            d = out / f"{m}_seed{s}"
            if (d / "done.json").exists():
                print(f"skip {d} (done)", flush=True)
                continue
            cfg = MAPPOConfig(seed=s, critic=m, total_steps=a.steps, lr=1e-4, ent_coef=0.003,
                              init_weights=str(out / f"bc_seed{s}" / "bc.json"), value_warmup_updates=10)
            t = time.perf_counter()
            summary = train(cfg, d)
            (d / "done.json").write_text(json.dumps(summary) + "\n", encoding="utf-8")
            print(f"{m} seed {s}: {json.dumps(summary)} in {time.perf_counter() - t:.0f} s", flush=True)
    print(f"all done in {time.perf_counter() - t0:.0f} s", flush=True)


if __name__ == "__main__":
    main()
