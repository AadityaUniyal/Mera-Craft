"""Golden files for sim v2 parity (Python reference -> TypeScript twin).

    python training/scripts/make_golden_v2.py          # write shared/golden/v2/*.json
    python training/scripts/make_golden_v2.py --check  # fail if the files are stale

worlds.json    world hashes for many seeds at 1, 2 and 3 districts, and one per district type
rollouts.json  full nights with the scripted cast: every unit's action and the state
               hash on every tick, sparse observation samples, final scores and reward sums
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "training"))

import numpy as np  # noqa: E402

from lanternfall.v2 import Cast, Sim, generate_world, observe, world_hash  # noqa: E402
from lanternfall.v2.sim import SPEC, TYPES  # noqa: E402

OUT = ROOT / "shared" / "golden" / "v2"

ROLLOUTS = [
    {"seed": 0, "districts": 1, "teams": [0, 1], "eps": [20, 20]},
    {"seed": 1, "districts": 1, "teams": [0, 0], "eps": [0, 30]},
    {"seed": 2, "districts": 1, "teams": [0, 1], "eps": [10, 10], "thief": False, "merchant": False},
    {"seed": 3, "districts": 1, "teams": [0, 1], "eps": [20, 20], "layout": ["rooftops"]},
    {"seed": 4, "districts": 1, "teams": [0, 0], "eps": [20, 20], "layout": ["bell"]},
    {"seed": 5, "districts": 1, "teams": [0, 1], "eps": [40, 40], "layout": ["canal"]},
    {"seed": 9, "districts": 1, "teams": [0, 1, 0, 1], "eps": [20, 20, 20, 20], "layout": ["wharf"]},
    {"seed": 6, "districts": 2, "teams": [0, 1], "eps": [20, 20]},
    {"seed": 7, "districts": 2, "teams": [0, 0, 0], "eps": [10, 20, 30]},
    {"seed": 8, "districts": 3, "teams": [0, 0, 0, 0], "eps": [20, 20, 20, 20]},
    {"seed": 50000, "districts": 1, "teams": [0, 1], "eps": [20, 20]},
    {"seed": 100000, "districts": 2, "teams": [0, 0], "eps": [20, 20]},
]
OBS_TICKS = [0, 1, 300, 650, 899]


def sparse(o: np.ndarray):
    return [[int(i), float(o[i])] for i in np.flatnonzero(o)]


def viewers(sim: Sim):
    v = [("lighter", 0), ("lighter", len(sim.lighters) - 1)]
    if sim.shades:
        v.append(("shade", 0))
    if sim.thief is not None:
        v.append(("thief", 0))
    if sim.merchant is not None:
        v.append(("merchant", 0))
    return v


def rollout(cfg: dict) -> dict:
    s = Sim(cfg["seed"], cfg["districts"], cfg["teams"], cfg.get("thief", True), cfg.get("merchant", True), cfg.get("layout"))
    cast = Cast(s, cfg["seed"], cfg["eps"])
    actions, hashes, obs = [], [], []
    sums = {"lighters": [0.0] * len(s.lighters), "shades": 0.0, "thief": 0.0, "merchant": 0.0}
    while not s.done:
        if s.tick in OBS_TICKS:
            for role, idx in viewers(s):
                obs.append({"tick": s.tick, "role": role, "idx": idx, "values": sparse(observe(s, role, idx))})
        la, sa, ta, ma = cast.actions(s)
        actions.append("".join(map(str, la)) + "|" + "".join(map(str, sa)) + "|" + f"{ta}{ma}")
        r = s.step(la, sa, ta, ma).rewards
        for i, v in enumerate(r["lighters"]):
            sums["lighters"][i] += v
        for k in ("shades", "thief", "merchant"):
            sums[k] += r[k]
        hashes.append(s.state_hash())
    return {
        **cfg,
        "world_hash": world_hash(s.world),
        "actions": actions,
        "hashes": hashes,
        "obs": obs,
        "team_scores": {str(t): s.team_score(t) for t in s.teams()},
        "thief_score": s.thief.score if s.thief else 0,
        "merchant_sales": s.merchant.sales if s.merchant else 0,
        "reward_sums": {
            "lighters": [round(v, 6) for v in sums["lighters"]],
            "shades": round(sums["shades"], 6),
            "thief": round(sums["thief"], 6),
            "merchant": round(sums["merchant"], 6),
        },
    }


def build() -> dict:
    worlds = []
    for d, seeds in ((1, range(0, 120)), (2, range(0, 30)), (3, range(0, 10))):
        for seed in seeds:
            w = generate_world(seed, d)
            worlds.append({"seed": seed, "districts": d, "types": w.types, "hash": world_hash(w)})
    for t in TYPES:
        w = generate_world(1000, 1, [t])
        worlds.append({"seed": 1000, "districts": 1, "layout": [t], "types": w.types, "hash": world_hash(w)})
    return {
        "worlds.json": {"spec": SPEC["version"], "worlds": worlds},
        "rollouts.json": {"spec": SPEC["version"], "obs_ticks": OBS_TICKS, "rollouts": [rollout(c) for c in ROLLOUTS]},
    }


def dump(obj) -> str:
    return json.dumps(obj, separators=(",", ":")) + "\n"


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--check", action="store_true")
    args = ap.parse_args()
    files = build()
    stale = []
    for name, obj in files.items():
        path = OUT / name
        text = dump(obj)
        if args.check:
            if not path.exists() or path.read_text(encoding="utf-8") != text:
                stale.append(name)
        else:
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(text, encoding="utf-8", newline="\n")
            print(f"wrote {path.relative_to(ROOT)} ({len(text) // 1024} KB)")
    if args.check:
        if stale:
            print("stale golden files:", ", ".join(stale), "- run make_golden_v2.py")
            sys.exit(1)
        print("v2 golden files up to date")


if __name__ == "__main__":
    main()
