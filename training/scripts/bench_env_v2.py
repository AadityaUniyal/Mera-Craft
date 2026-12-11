"""Throughput of sim v2, for setting training budgets (GAME_PLAN.md §7.1, Week 3 gate).

    python training/scripts/bench_env_v2.py [--nights 2] [--repeats 3] [--workers 8]

Run it in a normal foreground terminal: Windows may run background jobs in
"efficiency mode", which slows a single process far more than a worker pool.

Measures, for 1, 2 and 3 districts:
  sim       sim.step only, random actions for every unit
  sim_obs   sim.step plus one observation (what a learner needs)
  cast      sim.step with the full scripted cast choosing actions
  env       the Gymnasium env (learner random, everyone else scripted)
and the aggregate env throughput with N worker processes.

Every measurement covers whole nights (the Shade count grows through the night,
so partial nights are not comparable). Laptop CPUs change speed with power
state, so repeats are interleaved across modes, each number is the median with
its range, and a fixed CPU calibration loop is timed before and after.
Writes eval/bench_env_v2.json.
"""

from __future__ import annotations

import argparse
import json
import multiprocessing as mp
import platform
import statistics
import subprocess
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "training"))

from lanternfall.sim import Rng  # noqa: E402
from lanternfall.v2 import Cast, Sim, observe  # noqa: E402
from lanternfall.v2.env import LanternfallV2Env  # noqa: E402

TEAMS = {1: (0, 1), 2: (0, 1), 3: (0, 0, 0, 0)}


NIGHT = 900


def calibrate() -> float:
    """Seconds for a fixed pure-Python loop: a speed reference for this moment."""
    t0 = time.perf_counter()
    x = 0
    for i in range(2_000_000):
        x += i * i % 7
    return round(time.perf_counter() - t0, 3)


def run_sim(d: int, nights: int, mode: str) -> float:
    rng = Rng(12345)
    done_steps = 0
    t0 = time.perf_counter()
    for seed in range(nights):
        s = Sim(seed, d, TEAMS[d])
        cast = Cast(s, seed, [20] * len(s.lighters)) if mode == "cast" else None
        while not s.done:
            if cast is not None:
                s.step(*cast.actions(s))
            else:
                s.step(
                    [rng.int(8) for _ in s.lighters],
                    [rng.int(5) for _ in s.shades],
                    rng.int(6),
                    rng.int(5),
                )
                if mode == "sim_obs":
                    observe(s, "lighter", 1 if len(s.lighters) > 1 else 0)
            done_steps += 1
    return done_steps / (time.perf_counter() - t0)


def run_env(d: int, nights: int) -> float:
    env = LanternfallV2Env(districts=d, teams=TEAMS[d], agent=1)
    t0 = time.perf_counter()
    for n in range(nights):
        env.reset(seed=0, options={"map_seed": n})
        done = False
        while not done:
            _, _, done, _, _ = env.step(env.action_space.sample())
    return nights * NIGHT / (time.perf_counter() - t0)


def _worker(args):
    d, nights = args
    return run_env(d, nights)


def run_parallel(d: int, nights: int, workers: int) -> float:
    with mp.get_context("spawn").Pool(workers) as pool:
        pool.map(_worker, [(1, 0)] * workers)  # warm up imports
        t0 = time.perf_counter()
        pool.map(_worker, [(d, nights)] * workers)
        return workers * nights * NIGHT / (time.perf_counter() - t0)


def power_state() -> str:
    if platform.system() != "Windows":
        return "unknown"
    try:
        out = subprocess.run(
            ["powershell.exe", "-NoProfile", "-NonInteractive", "-Command",
             "(Get-CimInstance -ClassName Win32_Battery | Select-Object -First 1 -ExpandProperty BatteryStatus)"],
            capture_output=True, text=True, timeout=20,
        ).stdout.strip()
        return {"1": "battery (discharging)", "2": "mains"}.get(out, f"BatteryStatus={out or 'none'}")
    except Exception:  # noqa: BLE001
        return "unknown"


def summary(samples):
    return {"median": round(statistics.median(samples)), "min": round(min(samples)), "max": round(max(samples))}


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--nights", type=int, default=2)
    ap.add_argument("--repeats", type=int, default=3)
    ap.add_argument("--workers", type=int, default=max(1, (mp.cpu_count() or 2) // 2))
    args = ap.parse_args()

    cal_before = calibrate()
    results = {}
    for d in (1, 2, 3):
        nights = max(1, args.nights // d)
        samples = {m: [] for m in ("sim", "sim_obs", "cast", "env")}
        for _ in range(args.repeats):  # interleave modes so clock changes hit all of them
            for mode in ("sim", "sim_obs", "cast"):
                samples[mode].append(run_sim(d, nights, mode))
            samples["env"].append(run_env(d, nights))
        row = {m: summary(v) for m, v in samples.items()}
        row[f"env_x{args.workers}_processes"] = summary([run_parallel(d, nights, args.workers) for _ in range(2)])
        results[f"districts_{d}"] = row
        print(d, json.dumps(row), flush=True)
    cal_after = calibrate()

    out = {
        "unit": "environment steps per second (one step = one tick for every unit)",
        "nights_per_measurement": {"1": args.nights, "2": max(1, args.nights // 2), "3": max(1, args.nights // 3)},
        "repeats": args.repeats,
        "cpu_calibration_seconds": {"before": cal_before, "after": cal_after},
        "results": results,
        "python": platform.python_version(),
        "machine": platform.processor() or platform.machine(),
        "logical_cpus": mp.cpu_count(),
        "power": power_state(),
        "os": platform.platform(),
        "note": "Pure-Python reference sim. Median of repeats with min/max. If the calibration times differ a lot, the CPU clock changed during the run.",
    }
    path = ROOT / "eval" / "bench_env_v2.json"
    path.parent.mkdir(exist_ok=True)
    path.write_text(json.dumps(out, indent=2) + "\n", encoding="utf-8", newline="\n")
    print(json.dumps(out, indent=2))


if __name__ == "__main__":
    main()
