"""Generate golden parity files from the Python reference sim.

    python training/scripts/make_golden.py          # write shared/golden/*.json
    python training/scripts/make_golden.py --check  # fail if regenerating would change them

The TypeScript tests (apps/web/lib/sim/parity.test.ts) replay these files through the
TS sim and brains and must reproduce every map hash, state hash, action, observation and score.
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "training"))

from lanternfall.brains import RandomBrain, ScriptedBrain  # noqa: E402
from lanternfall.obs import observe  # noqa: E402
from lanternfall.sim import SPEC, Sim, generate_map, map_hash  # noqa: E402

OUT = ROOT / "shared" / "golden"
MAP_SEEDS = list(range(500)) + [50_000, 50_999, 100_000, 100_999]
ROLLOUTS = [
    # (seed, coop, keeper_eps, agent_brain)
    (0, False, 15, "scripted"),
    (1, False, 15, "random"),
    (2, True, 15, "scripted"),
    (3, True, 15, "random"),
    (17, False, 0, "scripted"),
    (42, True, 30, "scripted"),
    (123, False, 30, "random"),
    (999, True, 0, "random"),
    (50_000, False, 15, "scripted"),
    (50_001, True, 15, "scripted"),
    (100_000, False, 15, "scripted"),
    (100_001, True, 15, "random"),
]
OBS_EVERY = 60


def make_maps() -> dict:
    return {"spec_version": SPEC["version"], "maps": {str(s): map_hash(generate_map(s)) for s in MAP_SEEDS}}


def make_rollouts() -> dict:
    runs = []
    for seed, coop, keeper_eps, agent_brain in ROLLOUTS:
        sim = Sim(seed, coop=coop)
        keeper = ScriptedBrain(seed, 0, eps_pct=keeper_eps)
        agent = ScriptedBrain(seed, 1) if agent_brain == "scripted" else RandomBrain(seed, 1)
        actions, hashes, obs_samples = [], [], []
        reward_sums = [0.0, 0.0]
        while not sim.done:
            if sim.tick % OBS_EVERY == 0:
                obs_samples.append(
                    {"tick": sim.tick, "obs": [[float(v) for v in observe(sim, i)] for i in range(2)]}
                )
            a = [keeper.act(sim, 0), agent.act(sim, 1)]
            res = sim.step(a)
            actions.append(a)
            hashes.append(sim.state_hash())
            reward_sums = [reward_sums[i] + res.rewards[i] for i in range(2)]
        obs_samples.append({"tick": sim.tick, "obs": [[float(v) for v in observe(sim, i)] for i in range(2)]})
        runs.append(
            {
                "seed": seed,
                "coop": coop,
                "keeper_eps": keeper_eps,
                "agent_brain": agent_brain,
                "actions": actions,
                "hashes": hashes,
                "obs_samples": obs_samples,
                "team_scores": [sim.team_score(0), sim.team_score(sim.lighters[1].team)],
                "reward_sums": [round(r, 6) for r in reward_sums],
            }
        )
    return {"spec_version": SPEC["version"], "obs_every": OBS_EVERY, "runs": runs}


def dump(obj: dict) -> str:
    return json.dumps(obj, separators=(",", ":")) + "\n"


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--check", action="store_true", help="verify committed goldens are up to date")
    args = ap.parse_args()
    files = {"maps.json": dump(make_maps()), "rollouts.json": dump(make_rollouts())}
    if args.check:
        stale = [n for n, text in files.items() if not (OUT / n).exists() or (OUT / n).read_text(encoding="utf-8") != text]
        if stale:
            print(f"Golden files out of date: {stale}. Run: python training/scripts/make_golden.py")
            return 1
        print("golden files up to date")
        return 0
    OUT.mkdir(parents=True, exist_ok=True)
    for name, text in files.items():
        (OUT / name).write_text(text, encoding="utf-8", newline="\n")
        print(f"wrote {OUT / name} ({len(text) / 1024:.0f} KB)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
