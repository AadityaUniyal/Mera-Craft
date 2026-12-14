"""Train Tallow (lighter 1, rival team) with PPO against the scripted Keeper proxy.

    cd training
    python scripts/train_tallow.py --seed 1 --total-steps 2000000

Writes runs/tallow/seed{seed}/ (relative to the current directory unless --out
is given): config.json, train_log.csv, last.json, best.json, last.pt.
Run it in a normal foreground terminal: Windows may run background jobs in
"efficiency mode", which slows the env worker processes a lot.
"""

from __future__ import annotations

import argparse
import json
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "training"))

from lanternfall.v2.ppo import PPOConfig, train  # noqa: E402


def main() -> None:
    d = PPOConfig()
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--seed", type=int, default=d.seed)
    ap.add_argument("--total-steps", type=int, default=d.total_steps)
    ap.add_argument("--num-envs", type=int, default=d.num_envs)
    ap.add_argument("--num-steps", type=int, default=d.num_steps)
    ap.add_argument("--districts", type=int, default=d.districts)
    ap.add_argument("--lr", type=float, default=d.lr)
    ap.add_argument("--ent-coef", type=float, default=d.ent_coef)
    ap.add_argument("--eval-every", type=int, default=d.eval_every, help="env steps between validations (0: off)")
    ap.add_argument("--eval-nights", type=int, default=d.eval_nights, help="validation nights per run (0: off)")
    ap.add_argument("--shaping", type=float, default=d.shaping, help="potential-based shaping coefficient (0: off)")
    ap.add_argument("--reward-scale", type=float, default=d.reward_scale)
    ap.add_argument("--init-weights", type=str, default=None, help="warm-start weights (exported JSON), e.g. from bc")
    ap.add_argument("--value-warmup-updates", type=int, default=d.value_warmup_updates)
    ap.add_argument("--torch-threads", type=int, default=d.torch_threads)
    ap.add_argument("--sync", action="store_true", help="step envs in this process (SyncVectorEnv)")
    ap.add_argument("--resume", action="store_true", help="continue from OUT/last.pt")
    ap.add_argument("--out", type=str, default=None, help="default: runs/tallow/seed{seed}")
    args = ap.parse_args()

    cfg = PPOConfig(
        seed=args.seed,
        total_steps=args.total_steps,
        num_envs=args.num_envs,
        num_steps=args.num_steps,
        districts=args.districts,
        lr=args.lr,
        ent_coef=args.ent_coef,
        eval_every=args.eval_every,
        eval_nights=args.eval_nights,
        torch_threads=args.torch_threads,
        shaping=args.shaping,
        reward_scale=args.reward_scale,
        init_weights=args.init_weights,
        value_warmup_updates=args.value_warmup_updates,
        async_envs=not args.sync,
    )
    out = Path(args.out or f"runs/tallow/seed{args.seed}")
    print(f"training Tallow -> {out.resolve()}  ({cfg.num_updates} updates of {cfg.batch_size} steps)", flush=True)
    t0 = time.perf_counter()
    summary = train(cfg, out, resume=args.resume)
    summary["wall_seconds"] = round(time.perf_counter() - t0, 1)
    print(json.dumps(summary, indent=2), flush=True)


if __name__ == "__main__":  # required: async env workers are spawned processes
    main()
