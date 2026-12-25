"""Train the Shade team with MAPPO (lanternfall/v2/mappo.py).

    cd training
    python scripts/train_shades.py --seed 1 --critic central --steps 1000000 --out runs/shades/central_seed1
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "training"))

from lanternfall.v2.mappo import MAPPOConfig, train  # noqa: E402


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--seed", type=int, default=1)
    ap.add_argument("--critic", choices=("central", "local"), default="central")
    ap.add_argument("--steps", type=int, default=1_000_000)
    ap.add_argument("--envs", type=int, default=12)
    ap.add_argument("--lr", type=float, default=3e-4)
    ap.add_argument("--ent-coef", type=float, default=0.01)
    ap.add_argument("--eval-every", type=int, default=200_000)
    ap.add_argument("--eval-nights", type=int, default=27)
    ap.add_argument("--init", default=None, help="warm-start actor (exported weights JSON)")
    ap.add_argument("--warmup", type=int, default=0, help="critic-only updates at the start")
    ap.add_argument("--out", required=True)
    a = ap.parse_args()
    cfg = MAPPOConfig(seed=a.seed, critic=a.critic, total_steps=a.steps, num_envs=a.envs, lr=a.lr,
                      ent_coef=a.ent_coef, eval_every=a.eval_every, eval_nights=a.eval_nights,
                      init_weights=a.init, value_warmup_updates=a.warmup)
    print(json.dumps(train(cfg, a.out)), flush=True)


if __name__ == "__main__":
    main()
