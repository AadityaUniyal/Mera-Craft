"""Golden nights for the /play session on sim v2 (Python reference -> browser GameSession).

    python training/scripts/make_golden_play_v2.py          # write shared/golden/v2/play.json
    python training/scripts/make_golden_play_v2.py --check  # fail if the file is stale

The browser plays one district of the type in PLAY_LAYOUT. Lighter 0 is the human and every
other unit uses the scripted cast (`Cast(sim, seed)`, eps 0). Here a scripted Keeper with
30% random actions stands in for the human. Its actions are recorded as a string, and the
TypeScript test feeds the same string to GameSession.tick and must reproduce:
- the agent's actions;
- the state hash after every tick;
- the final scores.
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "training"))

from lanternfall.v2 import Cast, Sim  # noqa: E402
from lanternfall.v2.brains import ScriptedLighter  # noqa: E402
from lanternfall.v2.sim import SPEC  # noqa: E402

OUT = ROOT / "shared" / "golden" / "v2" / "play.json"
PLAY_LAYOUT = ["canal"]
NIGHTS = [
    {"seed": 21, "mode": "race"},
    {"seed": 22, "mode": "coop"},
    {"seed": 4711, "mode": "race"},
    {"seed": 50003, "mode": "coop"},
]


def night(cfg: dict) -> dict:
    teams = [0, 0] if cfg["mode"] == "coop" else [0, 1]
    sim = Sim(cfg["seed"], 1, teams, True, True, PLAY_LAYOUT)
    cast = Cast(sim, cfg["seed"])
    stand_in = ScriptedLighter(cfg["seed"] + 777, 0, 30)
    human, agent, hashes = [], [], []
    while not sim.done:
        h = stand_in.act(sim, 0)
        la, sa, ta, ma = cast.actions(sim, {0: h})
        sim.step(la, sa, ta, ma)
        human.append(h)
        agent.append(la[1])
        hashes.append(sim.state_hash())
    return {
        **cfg,
        "human": "".join(map(str, human)),
        "agent": "".join(map(str, agent)),
        "hashes": hashes,
        "human_score": sim.team_score(sim.lighters[0].team),
        "agent_score": sim.team_score(sim.lighters[1].team),
    }


def build() -> dict:
    return {"spec": SPEC["version"], "layout": PLAY_LAYOUT, "nights": [night(c) for c in NIGHTS]}


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--check", action="store_true")
    args = ap.parse_args()
    text = json.dumps(build(), separators=(",", ":")) + "\n"
    if args.check:
        if not OUT.exists() or OUT.read_text(encoding="utf-8") != text:
            print("stale golden file: play.json - run make_golden_play_v2.py")
            sys.exit(1)
        print("v2 play golden up to date")
        return
    OUT.write_text(text, encoding="utf-8", newline="\n")
    print(f"wrote {OUT.relative_to(ROOT)} ({len(text) // 1024} KB)")


if __name__ == "__main__":
    main()
