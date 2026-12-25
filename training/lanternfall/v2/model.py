"""Policy network v1 for lighters (Tallow first, Wick later). Mirrors apps/web/lib/policy/net.ts.

Input: the 2207-value v2 observation. The first 18*11*11 values are the patch,
stored channel-major (channel, row, column), which is exactly torch's (C, H, W).
The remaining 29 values (20 scalars + 9 far-vector values) skip the conv encoder.

    patch (18, 11, 11)
      -> conv1 3x3, 16 channels, stride 1, padding 1 -> ReLU    (16, 11, 11)
      -> conv2 3x3, 32 channels, stride 2, padding 1 -> ReLU    (32, 6, 6)
      -> flatten (C, H, W order)                                 1152
    concat with the 29 extra values                              1181
      -> fc 256 -> ReLU
      -> pi: n_actions logits     v: 1 state value

n_actions is 8 for lighters (the default) and 5 for Shades; the same weight
format and TypeScript forward pass serve both (the loader reads n_actions).

About 0.8M multiply-adds per forward pass, so one agent costs well under a
millisecond in plain TypeScript. No action masking: an illegal move is a
no-op in the sim, so the policy learns to avoid it.

Weight export (`export_weights`) is the contract with the TypeScript forward
pass: JSON with every tensor as little-endian float32 in base64, in torch's
own memory layout (conv weight [out, in, kh, kw]; linear weight [out, in]).
"""

from __future__ import annotations

import base64
import json
from pathlib import Path
from typing import Dict, Union

import numpy as np
import torch
from torch import nn

from .obs import N_CH, OBS_DIM, P
from .sim import N_LIGHTER_ACTIONS

ARCH = "conv2-fc1-v1"
PATCH_DIM = N_CH * P * P
EXTRA_DIM = OBS_DIM - PATCH_DIM
CONV1, CONV2, HIDDEN = 16, 32, 256
CONV2_OUT = (P + 2 * 1 - 3) // 2 + 1  # 6 for P = 11
FLAT_DIM = CONV2 * CONV2_OUT * CONV2_OUT
# Tensor names in export order; the TypeScript loader expects exactly these.
TENSORS = ("conv1.weight", "conv1.bias", "conv2.weight", "conv2.bias", "fc.weight", "fc.bias", "pi.weight", "pi.bias", "v.weight", "v.bias")


def _init(layer: nn.Module, gain: float) -> nn.Module:
    nn.init.orthogonal_(layer.weight, gain)
    nn.init.zeros_(layer.bias)
    return layer


class PolicyNet(nn.Module):
    def __init__(self, n_actions: int = N_LIGHTER_ACTIONS) -> None:
        super().__init__()
        self.n_actions = int(n_actions)
        g = float(np.sqrt(2.0))
        self.conv1 = _init(nn.Conv2d(N_CH, CONV1, 3, stride=1, padding=1), g)
        self.conv2 = _init(nn.Conv2d(CONV1, CONV2, 3, stride=2, padding=1), g)
        self.fc = _init(nn.Linear(FLAT_DIM + EXTRA_DIM, HIDDEN), g)
        self.pi = _init(nn.Linear(HIDDEN, self.n_actions), 0.01)
        self.v = _init(nn.Linear(HIDDEN, 1), 1.0)

    def trunk(self, obs: torch.Tensor) -> torch.Tensor:
        b = obs.shape[0]
        patch = obs[:, :PATCH_DIM].reshape(b, N_CH, P, P)
        h = torch.relu(self.conv1(patch))
        h = torch.relu(self.conv2(h))
        h = torch.cat([h.reshape(b, -1), obs[:, PATCH_DIM:]], dim=1)
        return torch.relu(self.fc(h))

    def forward(self, obs: torch.Tensor):
        """Returns (logits [B, n_actions], value [B])."""
        h = self.trunk(obs)
        return self.pi(h), self.v(h).squeeze(-1)


def export_weights(net: PolicyNet, meta: Dict[str, object] | None = None) -> Dict[str, object]:
    sd = net.state_dict()
    tensors = {}
    for name in TENSORS:
        t = sd[name].detach().cpu().contiguous().numpy().astype("<f4")
        tensors[name] = {"shape": list(t.shape), "data": base64.b64encode(t.tobytes()).decode("ascii")}
    return {
        "format": "lanternfall-policy",
        "version": 1,
        "arch": ARCH,
        "obs_dim": OBS_DIM,
        "n_actions": net.n_actions,
        "meta": meta or {},
        "tensors": tensors,
    }


def load_weights(doc: Union[Dict[str, object], str, Path]) -> PolicyNet:
    if not isinstance(doc, dict):
        doc = json.loads(Path(doc).read_text(encoding="utf-8"))
    assert doc["format"] == "lanternfall-policy" and doc["arch"] == ARCH, "unknown weight file"
    net = PolicyNet(int(doc.get("n_actions", N_LIGHTER_ACTIONS)))
    sd = {}
    for name in TENSORS:
        t = doc["tensors"][name]
        arr = np.frombuffer(base64.b64decode(t["data"]), dtype="<f4").reshape(t["shape"])
        sd[name] = torch.from_numpy(arr.copy())
    net.load_state_dict(sd)
    return net
