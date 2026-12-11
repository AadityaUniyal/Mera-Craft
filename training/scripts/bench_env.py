"""Measure environment throughput (env steps per second) for the CPU training budget.

    python training/scripts/bench_env.py [--steps 20000]

Writes eval/bench_env.json with the machine description, so the number in the
model card is a measurement, not a guess.
"""

from __future__ import annotations

import argparse
import json
import platform
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "training"))

from lanternfall import LanternfallEnv  # noqa: E402


def bench(coop: bool, steps: int) -> float:
    env = LanternfallEnv(coop=coop)
    env.reset(seed=0)
    episode = 0
    t0 = time.perf_counter()
    for _ in range(steps):
        _, _, done, _, _ = env.step(env.action_space.sample())
        if done:
            episode += 1
            env.reset(seed=episode)
    return steps / (time.perf_counter() - t0)


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--steps", type=int, default=20_000)
    args = ap.parse_args()
    result = {
        "steps_per_config": args.steps,
        "race_sps": round(bench(False, args.steps)),
        "coop_sps": round(bench(True, args.steps)),
        "python": platform.python_version(),
        "machine": platform.processor() or platform.machine(),
        "os": platform.platform(),
        "note": "Single process, pure-Python sim, random agent vs scripted Keeper proxy.",
    }
    out = ROOT / "eval" / "bench_env.json"
    out.parent.mkdir(exist_ok=True)
    out.write_text(json.dumps(result, indent=2) + "\n", encoding="utf-8", newline="\n")
    print(json.dumps(result, indent=2))


if __name__ == "__main__":
    main()
