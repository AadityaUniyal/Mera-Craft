"""Gymnasium wrapper: the learning agent controls lighter 1 (Tallow in race, Wick in co-op).

Lighter 0 (the Keeper) is played by a scripted proxy whose randomness (eps_pct)
is resampled each episode, so the agent trains against a spread of "player"
skill levels instead of one fixed opponent.
"""

from __future__ import annotations

from typing import Optional, Tuple

import gymnasium as gym
import numpy as np

from .brains import ScriptedBrain
from .obs import OBS_DIM, observe
from .sim import N_ACTIONS, Sim

AGENT = 1
KEEPER = 0


class LanternfallEnv(gym.Env):
    metadata = {"render_modes": []}

    def __init__(self, coop: bool = False, keeper_eps_range: Tuple[int, int] = (0, 40)) -> None:
        super().__init__()
        self.coop = coop
        self.keeper_eps_range = keeper_eps_range
        self.observation_space = gym.spaces.Box(low=-1.0, high=1.0, shape=(OBS_DIM,), dtype=np.float32)
        self.action_space = gym.spaces.Discrete(N_ACTIONS)
        self.sim: Optional[Sim] = None
        self.keeper: Optional[ScriptedBrain] = None

    def reset(self, *, seed: Optional[int] = None, options: Optional[dict] = None):
        super().reset(seed=seed)
        map_seed = int(seed) if seed is not None else int(self.np_random.integers(0, 50_000))
        lo, hi = self.keeper_eps_range
        eps = int(self.np_random.integers(lo, hi + 1))
        self.sim = Sim(map_seed, coop=self.coop)
        self.keeper = ScriptedBrain(map_seed, KEEPER, eps_pct=eps)
        return observe(self.sim, AGENT), {"map_seed": map_seed, "keeper_eps": eps}

    def step(self, action: int):
        assert self.sim is not None and self.keeper is not None, "call reset() first"
        keeper_action = self.keeper.act(self.sim, KEEPER)
        res = self.sim.step([keeper_action, int(action)])
        obs = observe(self.sim, AGENT)
        info = {}
        if res.done:
            info = {
                "agent_score": self.sim.team_score(self.sim.lighters[AGENT].team),
                "keeper_score": self.sim.team_score(self.sim.lighters[KEEPER].team),
            }
        return obs, float(res.rewards[AGENT]), bool(res.done), False, info
