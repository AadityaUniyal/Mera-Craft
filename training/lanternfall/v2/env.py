"""Gymnasium wrapper for sim v2: one learning lighter, everyone else scripted.

The learner controls lighter `agent` (default 1: Tallow in a race, Wick in co-op).
The other lighters are scripted Keeper proxies whose randomness is resampled each
episode, so the learner meets a spread of "player" skill levels. Shades, the
thief and the merchant use the scripted baselines. Later weeks swap any of these
for trained policies (league opponents, the behaviour-cloned human model).
"""

from __future__ import annotations

from typing import Optional, Sequence, Tuple

import gymnasium as gym
import numpy as np

from .brains import Cast
from .obs import OBS_DIM, observe
from .sim import N_LIGHTER_ACTIONS, SPEC, Sim


class LanternfallV2Env(gym.Env):
    metadata = {"render_modes": []}

    def __init__(
        self,
        districts: int = 1,
        teams: Sequence[int] = (0, 1),
        agent: int = 1,
        keeper_eps_range: Tuple[int, int] = (0, 40),
        thief: bool = True,
        merchant: bool = True,
        seed_range: Tuple[int, int] = tuple(SPEC["seeds"]["train"]),
    ) -> None:
        super().__init__()
        assert 0 <= agent < len(teams)
        self.districts = districts
        self.teams = tuple(teams)
        self.agent = agent
        self.keeper_eps_range = keeper_eps_range
        self.thief = thief
        self.merchant = merchant
        self.seed_range = seed_range
        self.observation_space = gym.spaces.Box(low=-1.0, high=1.0, shape=(OBS_DIM,), dtype=np.float32)
        self.action_space = gym.spaces.Discrete(N_LIGHTER_ACTIONS)
        self.sim: Optional[Sim] = None
        self.cast: Optional[Cast] = None

    def reset(self, *, seed: Optional[int] = None, options: Optional[dict] = None):
        super().reset(seed=seed)
        lo, hi = self.seed_range
        map_seed = int(options["map_seed"]) if options and "map_seed" in options else int(self.np_random.integers(lo, hi + 1))
        elo, ehi = self.keeper_eps_range
        eps = [int(self.np_random.integers(elo, ehi + 1)) for _ in self.teams]
        self.sim = Sim(map_seed, self.districts, self.teams, self.thief, self.merchant)
        self.cast = Cast(self.sim, map_seed, eps)
        return observe(self.sim, "lighter", self.agent), {"map_seed": map_seed, "keeper_eps": eps}

    def step(self, action: int):
        assert self.sim is not None and self.cast is not None, "call reset() first"
        la, sa, ta, ma = self.cast.actions(self.sim, {self.agent: int(action)})
        res = self.sim.step(la, sa, ta, ma)
        obs = observe(self.sim, "lighter", self.agent)
        info = {}
        if res.done:
            me = self.sim.lighters[self.agent].team
            info = {
                "agent_team_score": self.sim.team_score(me),
                "other_team_scores": [self.sim.team_score(t) for t in self.sim.teams() if t != me],
                "thief_score": self.sim.thief.score if self.sim.thief else 0,
            }
        return obs, float(res.rewards["lighters"][self.agent]), bool(res.done), False, info
