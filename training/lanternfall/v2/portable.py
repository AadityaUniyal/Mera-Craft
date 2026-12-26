"""Trained Shades with a sampler that Python and the browser reproduce exactly (Phase 6.2b).

The test evaluation (eval_shades.py) samples Shade actions with `torch.multinomial` and a torch
generator (mappo.NetShades). The browser cannot reproduce torch's random stream, so the shipped
Shades sample from the *same distribution* with a different, portable stream:

* random numbers: the project's Park-Miller `Rng` (integer-exact in Python and JS), seeded with
  `brain_seed(seed, SLOT_SHADES)`, the seed the scripted Shade team uses;
* one draw per Shade that can act (move tick, not sated), in slot order: `u = rng.next() / Rng.M`;
* the action: inverse CDF of softmax(logits), exactly as `sampleAction` in
  apps/web/lib/policy/net.ts (max-shifted exponentials, subtract-as-you-go).

`sample_action` also returns the smallest distance between the draw and a CDF boundary, relative
to the total mass. The TypeScript forward pass matches torch to about 1e-6, so a margin far above
that means the browser picks the same action. scripts/check_shade_sampler.py checks on validation
nights that the two samplers give the same results up to noise.
"""

from __future__ import annotations

import math
from typing import List, Sequence, Tuple

import torch

from ..sim import Rng
from .brains import SLOT_SHADES, brain_seed
from .obs import observe
from .sim import SPEC, Sim

MOVE_EVERY = SPEC["shade"]["move_every"]


def sample_action(logits: Sequence[float], u: float) -> Tuple[int, float]:
    """Mirror of sampleAction (net.ts): returns (action, margin)."""
    n = len(logits)
    mx = max(logits)
    total = 0.0
    for x in logits:
        total += math.exp(x - mx)
    target = u * total
    last = 0
    margin = math.inf
    for i in range(n):
        p = math.exp(logits[i] - mx)
        if p > 0:
            last = i
        margin = min(margin, abs(target - p) / total)
        if target < p:
            return i, margin
        target -= p
    return last, margin


class SampledShades:
    """A trained Shade policy for every Shade, sampled with the portable stream.

    `act(sim)` has the shape of ShadeTeam.act (one action per Shade; 0 for Shades that cannot act),
    so it can replace the scripted team in a Cast. Calling it with a ShadeNight makes it a
    controller for shade_env.play_night.
    """

    name = "sampled-net-shades"

    def __init__(self, net, seed: int) -> None:
        self.net = net.eval()
        self.rng = Rng(brain_seed(seed, SLOT_SHADES))
        self.min_margin = math.inf
        self.draws = 0

    @torch.no_grad()
    def act(self, sim: Sim) -> List[int]:
        acts = [0] * len(sim.shades)
        if sim.tick % MOVE_EVERY != 0:
            return acts
        for k, s in enumerate(sim.shades):
            if s.sated > 0:
                continue
            logits, _ = self.net(torch.from_numpy(observe(sim, "shade", k)).unsqueeze(0))
            u = self.rng.next() / Rng.M
            a, margin = sample_action(logits[0].tolist(), u)
            acts[k] = a
            self.min_margin = min(self.min_margin, margin)
            self.draws += 1
        return acts

    def __call__(self, night) -> List[int]:
        acts = self.act(night.sim)
        return acts + [0] * (night.k - len(acts))
