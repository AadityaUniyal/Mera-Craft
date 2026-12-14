"""Gymnasium wrapper for sim v2: one learning lighter, everyone else scripted.

The learner controls lighter `agent` (default 1: Tallow in a race, Wick in co-op).
The other lighters are scripted Keeper proxies whose randomness is resampled each
episode, so the learner meets a spread of "player" skill levels. Shades, the
thief and the merchant use the scripted baselines. Later weeks swap any of these
for trained policies (league opponents, the behaviour-cloned human model).

Reward shaping (training only, off by default). With `shaping > 0` the reward
gets a potential-based term F = shaping * (gamma * phi(s') - phi(s)), with
phi = 0 at the end of the night (Ng, Harada & Russell, 1999). This kind of
shaping leaves the optimal policy unchanged; it only gives the learner a signal
while it has not yet discovered the slow carry-an-ember loop. phi is minus the
learner's path distance to its next goal, in units of SHAPING_CAP cells:
  - empty-handed: distance to the nearest stocked cart, plus SHAPING_LEG for the
    remaining cart-to-lantern leg (so a pickup does not look like a setback);
  - carrying: distance to the nearest lantern it can feed (target or rival).
Distances come from a multi-source BFS from the goal cells with lighter movement
rules, cached per goal set. Evaluation always uses the true team score.
"""

from __future__ import annotations

from typing import Optional, Sequence, Tuple

import gymnasium as gym
import numpy as np

from .brains import Cast
from .obs import OBS_DIM, observe
from ..obs import is_rival, is_target
from .sim import N_LIGHTER_ACTIONS, SPEC, Sim, bfs_multi

SHAPING_CAP = 40  # distances are clipped here and phi is scaled by 1 / SHAPING_CAP
SHAPING_LEG = 12  # assumed cart-to-lantern leg while empty-handed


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
        shaping: float = 0.0,
        shaping_gamma: float = 0.995,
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
        self.shaping = float(shaping)
        self.shaping_gamma = float(shaping_gamma)
        self._fields: dict = {}
        self._phi = 0.0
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
        self._fields = {}
        self._phi = self.potential() if self.shaping > 0 else 0.0
        return observe(self.sim, "lighter", self.agent), {"map_seed": map_seed, "keeper_eps": eps}

    def step(self, action: int):
        assert self.sim is not None and self.cast is not None, "call reset() first"
        la, sa, ta, ma = self.cast.actions(self.sim, {self.agent: int(action)})
        res = self.sim.step(la, sa, ta, ma)
        obs = observe(self.sim, "lighter", self.agent)
        raw = float(res.rewards["lighters"][self.agent])
        reward = raw
        if self.shaping > 0:
            phi_next = 0.0 if res.done else self.potential()
            reward += self.shaping * (self.shaping_gamma * phi_next - self._phi)
            self._phi = phi_next
        info = {"raw_reward": raw}
        if res.done:
            me = self.sim.lighters[self.agent].team
            info = {
                "raw_reward": raw,
                "agent_team_score": self.sim.team_score(me),
                "other_team_scores": [self.sim.team_score(t) for t in self.sim.teams() if t != me],
                "thief_score": self.sim.thief.score if self.sim.thief else 0,
            }
        return obs, reward, bool(res.done), False, info

    def potential(self) -> float:
        """phi(s) for the learner (see the module docstring); 0 <= -phi <= 1 + SHAPING_LEG / SHAPING_CAP."""
        sim = self.sim
        me = sim.lighters[self.agent]
        if me.carry > 0:
            goals = tuple((l.x, l.y) for l in sim.lanterns if is_target(l, me.team) or is_rival(l, me.team))
            extra = 0
        else:
            goals = tuple((c.x, c.y) for c in sim.carts if c.stock > 0)
            extra = SHAPING_LEG
        if not goals:
            return -(SHAPING_CAP + extra) / SHAPING_CAP
        field = self._fields.get(goals)
        if field is None:
            if len(self._fields) > 256:
                self._fields.clear()
            field = bfs_multi(sim.size, goals, sim.lmask, max_depth=SHAPING_CAP)
            self._fields[goals] = field
        return -(min(field[me.y][me.x], SHAPING_CAP) + extra) / SHAPING_CAP
