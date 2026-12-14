"""Golden files for PolicyNet parity (torch reference -> apps/web/lib/policy/net.ts).

    python training/scripts/make_golden_policy.py          # write shared/golden/policy/*.json
    python training/scripts/make_golden_policy.py --check  # recompute outputs from the STORED files

weights.json  a PolicyNet in the export_weights format. Seeded with torch.manual_seed(1234),
              then every bias is perturbed and the policy head is scaled up, so that the
              zero-init biases and the tiny (gain 0.01) policy head cannot hide a bug.
cases.json    observations from real v2 sims (several roles, 1 and 3 districts, early and
              late ticks) with the torch outputs in float32 and in float64 (net.double()).

--check never builds a new network: torch's random init may change across versions, so
the stored weights are the reference. It reloads them with load_weights, recomputes every
case and compares with the stored outputs.
"""

from __future__ import annotations

import argparse
import base64
import json
import sys
from pathlib import Path
from typing import Dict, List, Tuple

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "training"))

import numpy as np  # noqa: E402
import torch  # noqa: E402

from lanternfall.v2 import OBS_DIM, Cast, Sim, observe  # noqa: E402
from lanternfall.v2.model import ARCH, PolicyNet, export_weights, load_weights  # noqa: E402

OUT = ROOT / "shared" / "golden" / "policy"
SEED = 1234
BIAS_STD = 0.1  # bias perturbation; large enough to matter, small enough to keep ReLUs mixed
PI_SCALE = 100.0  # policy head gain 0.01 -> ~1, so logits are O(1) and differ visibly
CHECK_TOL = 1e-6

# (sim seed, districts, teams, ticks at which to sample, viewers). Viewers that do not exist
# at a tick (no shade spawned yet) are skipped; each sim contributes PER_SIM cases.
SIMS: List[Tuple[int, int, List[int], List[int], List[Tuple[str, int]]]] = [
    (11, 1, [0, 1], [0, 250, 600, 899], [("lighter", 1), ("lighter", 0), ("shade", 0), ("thief", 0), ("merchant", 0)]),
    (12, 3, [0, 1, 0, 1], [0, 450, 899], [("lighter", 3), ("lighter", 0), ("shade", 1), ("thief", 0), ("merchant", 0)]),
]
PER_SIM = 8


def b64f32(a: np.ndarray) -> str:
    return base64.b64encode(np.ascontiguousarray(a, dtype="<f4").tobytes()).decode("ascii")


def unb64f32(s: str) -> np.ndarray:
    return np.frombuffer(base64.b64decode(s), dtype="<f4").copy()


def build_net() -> PolicyNet:
    torch.manual_seed(SEED)
    net = PolicyNet()
    with torch.no_grad():
        for name, p in net.named_parameters():
            if name.endswith(".bias"):
                p.add_(torch.randn_like(p) * BIAS_STD)
        net.pi.weight.mul_(PI_SCALE)
    return net.eval()


def collect_obs() -> List[Dict[str, object]]:
    cases: List[Dict[str, object]] = []
    for seed, districts, teams, ticks, viewers in SIMS:
        sim = Sim(seed, districts, teams)
        cast = Cast(sim, seed, [20] * len(teams))
        per_sim: List[Dict[str, object]] = []
        while True:
            if sim.tick in ticks:
                # One viewer per tick, rotating, plus the learner's view (first viewer) every time.
                k = ticks.index(sim.tick)
                for role, idx in [viewers[0], viewers[1 + k % (len(viewers) - 1)], viewers[1 + (k + 2) % (len(viewers) - 1)]]:
                    if role == "shade" and idx >= len(sim.shades):
                        continue
                    if (role == "thief" and sim.thief is None) or (role == "merchant" and sim.merchant is None):
                        continue
                    o = observe(sim, role, idx).astype(np.float32)
                    assert o.shape == (OBS_DIM,)
                    per_sim.append({"seed": seed, "districts": districts, "tick": sim.tick, "role": role, "idx": idx, "obs": o})
            if sim.done or sim.tick >= max(ticks):
                break
            sim.step(*cast.actions(sim))
        cases.extend(per_sim[:PER_SIM])
    return cases


def run(net: PolicyNet, obs: np.ndarray) -> Tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray]:
    """Returns (logits32, value32, logits64, value64) for a batch of float32 observations."""
    with torch.no_grad():
        l32, v32 = net.float()(torch.from_numpy(obs))
        net64 = PolicyNet().double()
        net64.load_state_dict({k: v.double() for k, v in net.state_dict().items()})
        l64, v64 = net64(torch.from_numpy(obs).double())
    return l32.numpy(), v32.numpy(), l64.numpy(), v64.numpy()


def dump(obj) -> str:
    return json.dumps(obj, separators=(",", ":")) + "\n"


def generate() -> None:
    net = build_net()
    raw = collect_obs()
    obs = np.stack([c["obs"] for c in raw])
    l32, v32, l64, v64 = run(net, obs)
    weights = export_weights(net, {"source": "make_golden_policy.py", "seed": SEED, "bias_std": BIAS_STD, "pi_scale": PI_SCALE})
    cases = []
    for i, c in enumerate(raw):
        cases.append({
            "seed": c["seed"], "districts": c["districts"], "tick": c["tick"], "role": c["role"], "idx": c["idx"],
            "obs": b64f32(c["obs"]),
            "logits32": [float(x) for x in l32[i]], "value32": float(v32[i]),
            "logits64": [float(x) for x in l64[i]], "value64": float(v64[i]),
            "greedy": int(np.argmax(l64[i])),
        })
    OUT.mkdir(parents=True, exist_ok=True)
    for name, obj in (("weights.json", weights), ("cases.json", {"arch": ARCH, "obs_dim": OBS_DIM, "cases": cases})):
        text = dump(obj)
        (OUT / name).write_text(text, encoding="utf-8", newline="\n")
        print(f"wrote {(OUT / name).relative_to(ROOT)} ({len(text) // 1024} KB)")
    print(f"{len(cases)} cases; roles {sorted({c['role'] for c in cases})}; greedy actions {[c['greedy'] for c in cases]}")
    print(f"logit range [{l64.min():.4f}, {l64.max():.4f}], value range [{v64.min():.4f}, {v64.max():.4f}]")


def check() -> None:
    net = load_weights(OUT / "weights.json").eval()
    doc = json.loads((OUT / "cases.json").read_text(encoding="utf-8"))
    obs = np.stack([unb64f32(c["obs"]) for c in doc["cases"]])
    l32, v32, l64, v64 = run(net, obs)
    err32 = err64 = 0.0
    for i, c in enumerate(doc["cases"]):
        err32 = max(err32, float(np.abs(l32[i] - c["logits32"]).max()), abs(float(v32[i]) - c["value32"]))
        err64 = max(err64, float(np.abs(l64[i] - c["logits64"]).max()), abs(float(v64[i]) - c["value64"]))
        assert int(np.argmax(l64[i])) == c["greedy"], f"case {i}: greedy action changed"
    print(f"{len(doc['cases'])} cases; max abs error float32 {err32:.3e}, float64 {err64:.3e} (tolerance {CHECK_TOL:g})")
    if max(err32, err64) > CHECK_TOL:
        print("policy golden files do not match torch - regenerate with make_golden_policy.py")
        sys.exit(1)
    print("policy golden files consistent with torch")


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--check", action="store_true")
    args = ap.parse_args()
    check() if args.check else generate()


if __name__ == "__main__":
    main()
