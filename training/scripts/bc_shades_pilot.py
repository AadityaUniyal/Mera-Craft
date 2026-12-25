"""Pilot: behaviour-clone the scripted Shade team and score it on the 27 validation nights."""
import sys, time, json
from pathlib import Path
ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "training"))
import numpy as np, torch
from lanternfall.v2 import bc_shades
from lanternfall.v2.bc import train_bc
from lanternfall.v2.mappo import validate
from lanternfall.v2.model import PolicyNet, export_weights
from lanternfall.v2.shade_env import SHADE_ACTIONS

if __name__ == "__main__":
    nights, epochs, seed = int(sys.argv[1]), int(sys.argv[2]), 1
    t = time.perf_counter()
    X, Y = bc_shades.collect(range(nights))
    print(f"{X.shape[0]} samples from {nights} nights in {time.perf_counter()-t:.0f} s; labels {np.bincount(Y, minlength=5)}", flush=True)
    torch.set_num_threads(4); torch.manual_seed(seed)
    net = PolicyNet(SHADE_ACTIONS)
    acc = train_bc(net, X, Y, epochs=epochs, seed=seed)
    print("bc", acc, flush=True)
    out = Path("runs/shades_pilot/bc"); out.mkdir(parents=True, exist_ok=True)
    (out / "bc.json").write_text(json.dumps(export_weights(net, {"role": "shade", **acc})) + "\n", encoding="utf-8")
    torch.set_num_threads(1)
    print("val", validate(net, 27), flush=True)
