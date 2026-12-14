"""Week 4 Tallow pipeline: behaviour cloning, then PPO, for training seeds 1-5.

    cd training
    python scripts/run_tallow_week4.py                     # everything
    python scripts/run_tallow_week4.py --seeds 1 --ppo-steps 300000   # a quick look

Protocol, fixed before the runs (docs/TRAINING.md):
1. BC data: one DAgger-style night per train map seed 0..BC_NIGHTS-1 (scripted
   behaviour with 20% random actions, labels from the noise-free scripted brain).
   The same data serves every seed; seed s only changes BC's initialisation and
   batch order. Output: runs/tallow/bc_seed{s}/bc.json.
2. PPO from that warm start for --ppo-steps env steps (lr 1e-4, entropy 0.003,
   10 value-only warm-up updates, shaping 1.0, reward scale 0.1), validation on
   32 validation maps every 200k steps; best.json is picked on validation only.
   Output: runs/tallow/ppo_seed{s}/.
3. Then, once, on the test split (not run here):
   python scripts/eval_tallow.py --runs "runs/tallow/ppo_seed*/best.json" \\
       --init-runs "runs/tallow/bc_seed*/bc.json" --split test --workers 8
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

from lanternfall.v2.bc import collect, train_bc  # noqa: E402
from lanternfall.v2.model import PolicyNet, export_weights  # noqa: E402
from lanternfall.v2.ppo import PPOConfig, train  # noqa: E402

BC_NIGHTS = 256
BC_EPOCHS = 8


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--seeds", type=int, nargs="*", default=[1, 2, 3, 4, 5])
    ap.add_argument("--ppo-steps", type=int, default=1_000_000)
    ap.add_argument("--out", default="runs/tallow")
    ap.add_argument("--skip-bc", action="store_true", help="reuse existing bc.json files")
    args = ap.parse_args()
    out = Path(args.out)
    t0 = time.perf_counter()

    if not args.skip_bc:
        X, Y = collect(range(BC_NIGHTS))
        print(f"BC data: {X.shape[0]} samples from {BC_NIGHTS} nights in {time.perf_counter() - t0:.0f} s", flush=True)
        torch.set_num_threads(4)
        for s in args.seeds:
            torch.manual_seed(s)
            net = PolicyNet()
            t = time.perf_counter()
            acc = train_bc(net, X, Y, epochs=BC_EPOCHS, seed=s)
            meta = {"seed": s, "method": "behaviour cloning of the scripted lighter", "bc_nights": BC_NIGHTS,
                    "bc_epochs": BC_EPOCHS, **acc}
            d = out / f"bc_seed{s}"
            d.mkdir(parents=True, exist_ok=True)
            (d / "bc.json").write_text(json.dumps(export_weights(net, meta)) + "\n", encoding="utf-8")
            print(f"BC seed {s}: {acc} in {time.perf_counter() - t:.0f} s", flush=True)
        del X, Y

    for s in args.seeds:
        cfg = PPOConfig(
            seed=s, total_steps=args.ppo_steps, lr=1e-4, ent_coef=0.003, value_warmup_updates=10,
            eval_every=200_000, eval_nights=32, init_weights=str(out / f"bc_seed{s}" / "bc.json"),
        )
        t = time.perf_counter()
        summary = train(cfg, out / f"ppo_seed{s}")
        print(f"PPO seed {s}: {json.dumps(summary)} in {time.perf_counter() - t:.0f} s", flush=True)
    print(f"all done in {time.perf_counter() - t0:.0f} s", flush=True)


if __name__ == "__main__":
    main()
