"""Golden nights for the /play session on sim v2 (Python reference -> browser GameSession).

    python training/scripts/make_golden_play_v2.py          # write shared/golden/v2/play*.json
    python training/scripts/make_golden_play_v2.py --check  # fail if the files are stale

The browser plays one district of the type in PLAY_LAYOUT. Lighter 0 is the human and every
other unit uses the scripted cast (`Cast(sim, seed)`, eps 0). Here a scripted Keeper with
30% random actions stands in for the human. Its actions are recorded as a string, and the
TypeScript test feeds the same string to GameSession.tick and must reproduce:
- the agent's actions;
- the state hash after every tick;
- the final scores.

play_tallow.json does the same for race nights where lighter 1 is the trained Tallow shipped in
apps/web/public/models (manifest.json), acting greedily as NetPolicy does in evaluation. It also
records the smallest gap between Tallow's top two logits over each night. The TypeScript forward
pass matches torch to about 1e-6, not bit for bit, so a gap below that could flip an action.

play_shades.json adds the trained Shades shipped in apps/web/public/models, sampled with the
portable stream (lanternfall/v2/portable.py), in race nights (with the trained Tallow) and co-op
nights (with scripted Wick). It records the smallest distance between a Shade's random draw and a
CDF boundary, relative to the total mass; the same 1e-6 argument applies.
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "training"))

import numpy as np  # noqa: E402
import torch  # noqa: E402

from lanternfall.v2 import Cast, Sim, observe  # noqa: E402
from lanternfall.v2.model import load_weights  # noqa: E402
from lanternfall.v2.portable import SampledShades  # noqa: E402
from lanternfall.v2.brains import ScriptedLighter  # noqa: E402
from lanternfall.v2.sim import SPEC  # noqa: E402

GOLDEN = ROOT / "shared" / "golden" / "v2"
MODELS = ROOT / "apps" / "web" / "public" / "models"
PLAY_LAYOUT = ["canal"]
NIGHTS = [
    {"seed": 21, "mode": "race"},
    {"seed": 22, "mode": "coop"},
    {"seed": 4711, "mode": "race"},
    {"seed": 50003, "mode": "coop"},
]
SHADE_NIGHTS = [
    {"seed": 21, "mode": "race"},
    {"seed": 4711, "mode": "race"},
    {"seed": 22, "mode": "coop"},
    {"seed": 50003, "mode": "coop"},
]
TALLOW_NIGHTS = [
    {"seed": 21, "mode": "race"},
    {"seed": 4711, "mode": "race"},
    {"seed": 50003, "mode": "race"},
]


class Greedy:
    """Lighter 1 from a policy net: argmax of the logits (ties to the lowest action, like torch.argmax)."""

    def __init__(self, net) -> None:
        self.net = net.eval()
        self.min_gap = float("inf")

    def act(self, sim: Sim) -> int:
        with torch.no_grad():
            logits, _ = self.net(torch.from_numpy(observe(sim, "lighter", 1)).unsqueeze(0))
        top2 = np.sort(logits[0].numpy().astype(np.float64))[-2:]
        self.min_gap = min(self.min_gap, float(top2[1] - top2[0]))
        return int(torch.argmax(logits[0]).item())


def night(cfg: dict, agent_brain: Greedy | None = None, shade_brain: SampledShades | None = None) -> dict:
    teams = [0, 0] if cfg["mode"] == "coop" else [0, 1]
    sim = Sim(cfg["seed"], 1, teams, True, True, PLAY_LAYOUT)
    cast = Cast(sim, cfg["seed"])
    stand_in = ScriptedLighter(cfg["seed"] + 777, 0, 30)
    human, agent, hashes = [], [], []
    while not sim.done:
        h = stand_in.act(sim, 0)
        over = {0: h} if agent_brain is None else {0: h, 1: agent_brain.act(sim)}
        la, sa, ta, ma = cast.actions(sim, over)
        if shade_brain is not None:
            sa = shade_brain.act(sim)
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


def tallow_nights() -> dict:
    man = json.loads((MODELS / "manifest.json").read_text(encoding="utf-8"))
    entry = next(b for b in man["brains"] if b["character"] == "tallow")
    net = load_weights(MODELS / entry["file"])
    nights = []
    for c in TALLOW_NIGHTS:
        brain = Greedy(net)
        nights.append({**night(c, brain), "min_logit_gap": round(brain.min_gap, 6)})
    return {"spec": SPEC["version"], "layout": PLAY_LAYOUT, "brain": entry["id"], "sha256": entry["sha256"], "nights": nights}


def shade_nights() -> dict:
    man = json.loads((MODELS / "manifest.json").read_text(encoding="utf-8"))
    tallow = next(b for b in man["brains"] if b["character"] == "tallow")
    shades = next(b for b in man["brains"] if b["character"] == "shades")
    tnet = load_weights(MODELS / tallow["file"])
    snet = load_weights(MODELS / shades["file"])
    nights = []
    for c in SHADE_NIGHTS:
        agent = Greedy(tnet) if c["mode"] == "race" else None
        sb = SampledShades(snet, c["seed"])
        row = night(c, agent, sb)
        row["shade_draws"] = sb.draws
        row["min_cdf_margin"] = float(f"{sb.min_margin:.3g}")
        if agent is not None:
            row["min_logit_gap"] = round(agent.min_gap, 6)
        nights.append(row)
    return {"spec": SPEC["version"], "layout": PLAY_LAYOUT, "brain": tallow["id"], "shade_brain": shades["id"],
            "shade_sha256": shades["sha256"], "nights": nights}


def build() -> dict:
    return {
        "play.json": {"spec": SPEC["version"], "layout": PLAY_LAYOUT, "nights": [night(c) for c in NIGHTS]},
        "play_tallow.json": tallow_nights(),
        "play_shades.json": shade_nights(),
    }


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--check", action="store_true")
    args = ap.parse_args()
    stale = []
    for name, obj in build().items():
        out = GOLDEN / name
        text = json.dumps(obj, separators=(",", ":")) + "\n"
        if args.check:
            if not out.exists() or out.read_text(encoding="utf-8") != text:
                stale.append(name)
            continue
        out.write_text(text, encoding="utf-8", newline="\n")
        print(f"wrote {out.relative_to(ROOT)} ({len(text) // 1024} KB)")
    if args.check:
        if stale:
            print("stale golden files:", ", ".join(stale), "- run make_golden_play_v2.py")
            sys.exit(1)
        print("v2 play golden files up to date")


if __name__ == "__main__":
    main()
