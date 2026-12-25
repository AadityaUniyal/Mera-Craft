"""Shade team environment for multi-agent training (GAME_PLAN.md §7, Week 5).

The learner is the whole Shade team: one shared policy acts for every Shade
from that Shade's own 2,207-value observation (`observe(sim, "shade", k)`), and
the team shares one reward, the sim's Shade reward (embers taken from caught
lighters, plus drains of dim lanterns). Lighters, the thief and the merchant
are played by other brains: lighter 0 is a scripted Keeper with a random
epsilon, lighter 1 is drawn from a **Keeper population** (below).

Decisions. Shades only act on move ticks (`tick % move_every == 0`) and only
when not sated, so one env step is one *decision*: the env applies the Shade
actions on a move tick, plays the following off tick, and then keeps playing
move-tick pairs with no Shade input while no Shade could act (before the first
spawn at tick 60, or while every Shade is sated). The reward of a step is the
Shade reward summed over every tick it covered. Discounting is per decision.

Agents come and go (Shades spawn during the night; sated Shades skip turns),
so observations and actions are padded to `max_shades = 3 * districts` slots
with an `active` mask. A Shade's slot is its index in `sim.shades`, which never
changes once it spawns. Actions for inactive slots are ignored.

The observation space is one flat Box so gymnasium's vector envs can carry it:
    [ K * OBS_DIM per-Shade observations | K active flags | STATE_DIM global state ]
use `split_obs` to take it apart. The global state (`global_state`) is the
whole map seen from above. It is only given to the critic in training, never
to the actors, as in MAPPO's centralised training with decentralised execution
(Yu et al., 2022).
"""

from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path
from typing import Callable, Dict, List, Optional, Sequence, Tuple

import gymnasium as gym
import numpy as np

from . import brains
from .brains import ScriptedLighter, ScriptedMerchant, ScriptedThief
from .obs import OBS_DIM, observe
from .sim import SPEC, Sim

ROOT = Path(__file__).resolve().parents[3]
SHADE_ACTIONS = len(SPEC["shade_actions"])  # 5: stay, N, S, E, W
MOVE_EVERY = SPEC["shade"]["move_every"]
TEAMS = (0, 1)  # lighter 0: scripted Keeper; lighter 1: a member of the Keeper population

# ---- Keeper population --------------------------------------------------------------------------------
# Fixed before training. Train members and held-out test members never overlap: the Tallow nets of
# training seeds 1-3 are used in training, those of seeds 4-5 only in the held-out evaluation.
TALLOW_RUNS = ROOT / "training" / "runs" / "tallow"


@dataclass(frozen=True)
class Member:
    """One Keeper-population member that plays lighter 1."""

    name: str
    kind: str  # "scripted" or "net"
    eps: int = 0  # scripted: random-action percentage
    path: str = ""  # net: exported-weights JSON, relative to the repo root

    def resolve(self) -> Path:
        return ROOT / self.path


def _net(name: str, rel: str) -> Member:
    return Member(name, "net", path=rel)


TRAIN_POPULATION: Tuple[Member, ...] = (
    Member("scripted-eps0", "scripted", 0),
    Member("scripted-eps20", "scripted", 20),
    Member("scripted-eps40", "scripted", 40),
    *(_net(f"tallow-ppo-s{s}", f"training/runs/tallow/ppo_seed{s}/best.json") for s in (1, 2, 3)),
    *(_net(f"tallow-bc-s{s}", f"training/runs/tallow/bc_seed{s}/bc.json") for s in (1, 2, 3)),
)
HELDOUT_POPULATION: Tuple[Member, ...] = (
    Member("scripted-eps10", "scripted", 10),
    Member("scripted-eps30", "scripted", 30),
    *(_net(f"tallow-ppo-s{s}", f"training/runs/tallow/ppo_seed{s}/best.json") for s in (4, 5)),
    *(_net(f"tallow-bc-s{s}", f"training/runs/tallow/bc_seed{s}/bc.json") for s in (4, 5)),
)
POPULATIONS = {"train": TRAIN_POPULATION, "heldout": HELDOUT_POPULATION, "scripted": TRAIN_POPULATION[:3]}


def check_population(members: Sequence[Member]) -> None:
    missing = [m.path for m in members if m.kind == "net" and not m.resolve().exists()]
    if missing:
        raise FileNotFoundError(
            "Keeper population weights are missing (they live in the git-ignored training/runs/; "
            "run training/scripts/run_tallow_week4.py first): " + ", ".join(missing)
        )


_NET_CACHE: Dict[str, object] = {}


def member_brain(m: Member, map_seed: int, i: int):
    """A lighter brain with `act(sim, i)` for member m playing lighter i, reset for this night."""
    if m.kind == "scripted":
        return ScriptedLighter(map_seed, i, m.eps)
    from .evaluate import NetPolicy  # imports torch lazily

    pol = _NET_CACHE.get(m.path)
    if pol is None:
        import torch

        torch.set_num_threads(1)
        pol = NetPolicy(str(m.resolve()), greedy=True, name=m.name)
        _NET_CACHE[m.path] = pol
    pol.reset(map_seed, i)
    return pol


# ---- global state (critic only) -------------------------------------------------------------------------
STATE_CH = 16
STATE_EXTRA = 4


def state_dim(districts: int) -> int:
    s = 24 * districts
    return STATE_CH * s * s + STATE_EXTRA


def _static_planes(sim: Sim) -> np.ndarray:
    s = sim.size
    pl = np.zeros((4, s, s), dtype=np.float32)
    for y in range(s):
        row, hrow = sim.grid[y], sim.height[y]
        for x in range(s):
            c = row[x]
            pl[0, y, x] = 0.0 if c in (0, 3, 5, 6) else 1.0  # not walkable (FLOOR, BRIDGE, RAMP, LADDER walk)
            pl[1, y, x] = 1.0 if c == 2 else 0.0
            pl[2, y, x] = hrow[x] / 2.0
            pl[3, y, x] = 1.0 if c == 6 else (0.5 if c == 5 else 0.0)
    return pl


def global_state(sim: Sim, static: np.ndarray) -> np.ndarray:
    """Whole-map planes (16 x size x size, channel-major) + 4 scalars, float32.

    Channels: 0-3 terrain (blocked, water, height/2, connector), 4 lantern light / max,
    5 dim lantern (0 < light <= dim_light, drainable), 6 lit cell, 7 cart stock / max,
    8 lighters (count / 2), 9 embers carried / max_carry, 10 stunned lighters, 11 active Shades,
    12 sated Shades, 13 thief, 14 smoked cell, 15 lure.
    Scalars: night fraction, Shades / max Shades, total carried / (2 * max_carry), lit lanterns / lanterns.
    """
    s = sim.size
    ls, cart, max_carry = SPEC["lantern"], SPEC["cart"], SPEC["max_carry"]
    pl = np.zeros((STATE_CH, s, s), dtype=np.float32)
    pl[:4] = static
    lit_lanterns = 0
    for l in sim.lanterns:
        pl[4, l.y, l.x] = l.light / ls["max_light"]
        if 0 < l.light <= ls["dim_light"]:
            pl[5, l.y, l.x] = 1.0
        if l.light > 0:
            lit_lanterns += 1
    pl[6] = np.asarray(sim.lit_now(), dtype=np.float32)
    for c in sim.carts:
        pl[7, c.y, c.x] = c.stock / cart["max_stock"]
    carried = 0
    for lt in sim.lighters:
        pl[8, lt.y, lt.x] += 0.5
        pl[9, lt.y, lt.x] += lt.carry / max_carry
        if lt.stun > 0:
            pl[10, lt.y, lt.x] = 1.0
        carried += lt.carry
    for sh in sim.shades:
        pl[11 if sh.sated == 0 else 12, sh.y, sh.x] += 0.5
    if sim.thief is not None:
        pl[13, sim.thief.y, sim.thief.x] = 1.0
    for sm in sim.smokes:
        pl[14, max(0, sm.y - 1):sm.y + 2, max(0, sm.x - 1):sm.x + 2] = 1.0
    for lu in sim.lures:
        pl[15, lu.y, lu.x] = 1.0
    extra = np.array([
        sim.tick / SPEC["ticks_per_night"],
        len(sim.shades) / max_shades(sim.districts),
        carried / (2.0 * max_carry),
        lit_lanterns / max(1, len(sim.lanterns)),
    ], dtype=np.float32)
    return np.concatenate([pl.reshape(-1), extra])


def max_shades(districts: int) -> int:
    return SPEC["shade"]["schedule"][-1][1] * districts * districts


def split_obs(flat: np.ndarray, k: int) -> Tuple[np.ndarray, np.ndarray, np.ndarray]:
    """[..., K*OBS_DIM + K + STATE] -> (obs [..., K, OBS_DIM], active [..., K], state [..., STATE])."""
    lead = flat.shape[:-1]
    obs = flat[..., :k * OBS_DIM].reshape(*lead, k, OBS_DIM)
    active = flat[..., k * OBS_DIM:k * OBS_DIM + k]
    state = flat[..., k * OBS_DIM + k:]
    return obs, active, state


# ---- one night, any Shade controller ---------------------------------------------------------------------
NIGHT_METRICS = ("shade_reward", "embers_caught", "catches", "drains", "keeper_scores", "lit_at_dawn", "decisions")


class ShadeNight:
    """One night with an external Shade controller.

    `begin()` plays until the first decision (or the end of the night) and returns
    whether a decision is pending; `decide(actions)` applies actions for every slot
    (a sequence of length >= len(sim.shades); inactive slots are ignored), plays
    until the next decision and returns the Shade reward collected meanwhile.
    """

    def __init__(self, map_seed: int, member: Member, keeper_eps: int, districts: int = 1) -> None:
        self.sim = Sim(map_seed, districts, TEAMS, True, True)
        self.map_seed = map_seed
        self.k = max_shades(districts)
        self.lighters = [ScriptedLighter(map_seed, 0, keeper_eps), member_brain(member, map_seed, 1)]
        self.thief = ScriptedThief(map_seed)
        self.merchant = ScriptedMerchant(map_seed)
        self.metrics = {m: 0.0 for m in NIGHT_METRICS}
        self._static: Optional[np.ndarray] = None

    def active(self) -> np.ndarray:
        a = np.zeros(self.k, dtype=np.float32)
        if self.sim.tick % MOVE_EVERY == 0:
            for j, s in enumerate(self.sim.shades):
                if s.sated == 0:
                    a[j] = 1.0
        return a

    def _tick(self, shade_actions: Sequence[int]) -> float:
        sim = self.sim
        la = [b.act(sim, i) for i, b in enumerate(self.lighters)]
        res = sim.step(la, list(shade_actions[:len(sim.shades)]), self.thief.act(sim), self.merchant.act(sim))
        r = float(res.rewards["shades"])
        m = self.metrics
        m["shade_reward"] += r
        for e in res.events:
            if e["type"] == "caught":
                m["catches"] += 1
                m["embers_caught"] += e["lost"]
            elif e["type"] == "drain":
                m["drains"] += 1
        if res.done:
            m["keeper_scores"] = float(sum(sim.team_score(t) for t in sim.teams()))
            m["lit_at_dawn"] = float(sum(1 for l in sim.lanterns if l.light > 0))
        return r

    def _advance(self) -> Tuple[float, bool]:
        """Plays ticks with no Shade input until a Shade can act or the night ends."""
        r = 0.0
        while not self.sim.done and not self.active().any():
            r += self._tick([0] * len(self.sim.shades))
        return r, not self.sim.done

    def begin(self) -> bool:
        _, pending = self._advance()
        return pending

    def decide(self, actions: Sequence[int]) -> Tuple[float, bool]:
        assert not self.sim.done and self.sim.tick % MOVE_EVERY == 0
        act = self.active()
        moves = [int(actions[j]) if act[j] else 0 for j in range(len(self.sim.shades))]
        self.metrics["decisions"] += 1
        r = self._tick(moves)
        r2, pending = self._advance()
        return r + r2, pending

    def shade_obs(self) -> Tuple[np.ndarray, np.ndarray]:
        """Per-slot observations (zeros for inactive slots) and the active mask."""
        act = self.active()
        obs = np.zeros((self.k, OBS_DIM), dtype=np.float32)
        for j in np.flatnonzero(act):
            obs[j] = observe(self.sim, "shade", int(j))
        return obs, act

    def state(self) -> np.ndarray:
        if self._static is None:
            self._static = _static_planes(self.sim)
        return global_state(self.sim, self._static)


def play_night(controller: Callable[[ShadeNight], Sequence[int]], map_seed: int, member: Member, keeper_eps: int,
               districts: int = 1) -> Dict[str, float]:
    """Plays one night with `controller(night) -> actions per slot` at every decision; returns NIGHT_METRICS."""
    night = ShadeNight(map_seed, member, keeper_eps, districts)
    pending = night.begin()
    while pending:
        _, pending = night.decide(controller(night))
    return dict(night.metrics)


# ---- baselines -------------------------------------------------------------------------------------------
class ScriptedShades:
    """The hand-written Shade team (brains.ShadeTeam), as a controller. It is only asked on decision ticks,
    which is exactly when ShadeTeam.act would draw from its RNG, so it behaves as in a fully scripted night."""

    def __init__(self, map_seed: int) -> None:
        self.team = brains.ShadeTeam(map_seed)

    def __call__(self, night: ShadeNight) -> List[int]:
        return self.team.act(night.sim)


class RandomShades:
    def __init__(self, map_seed: int) -> None:
        self.rng = np.random.default_rng(brains.brain_seed(map_seed, brains.SLOT_SHADES))

    def __call__(self, night: ShadeNight) -> List[int]:
        return [int(a) for a in self.rng.integers(0, SHADE_ACTIONS, size=night.k)]


# ---- gymnasium wrapper for training ---------------------------------------------------------------------
class ShadeTeamEnv(gym.Env):
    """Flat-Box wrapper of ShadeNight for vector envs (see the module docstring for the layout).

    Each reset draws a map seed from `seed_range`, a population member for lighter 1 and the Keeper's
    epsilon from `keeper_eps_range`, all from the env's own RNG.
    """

    metadata = {"render_modes": []}

    def __init__(
        self,
        population: str = "train",
        districts: int = 1,
        keeper_eps_range: Tuple[int, int] = (0, 40),
        seed_range: Tuple[int, int] = tuple(SPEC["seeds"]["train"]),
    ) -> None:
        super().__init__()
        self.members = POPULATIONS[population]
        check_population(self.members)
        self.districts = districts
        self.k = max_shades(districts)
        self.keeper_eps_range = keeper_eps_range
        self.seed_range = seed_range
        self.dim = self.k * OBS_DIM + self.k + state_dim(districts)
        self.observation_space = gym.spaces.Box(low=-1.0, high=1.0, shape=(self.dim,), dtype=np.float32)
        self.action_space = gym.spaces.MultiDiscrete([SHADE_ACTIONS] * self.k)
        self.night: Optional[ShadeNight] = None

    def _flat(self) -> np.ndarray:
        obs, act = self.night.shade_obs()
        return np.concatenate([obs.reshape(-1), act, self.night.state()]).astype(np.float32)

    def reset(self, *, seed: Optional[int] = None, options: Optional[dict] = None):
        super().reset(seed=seed)
        while True:
            lo, hi = self.seed_range
            map_seed = int(self.np_random.integers(lo, hi + 1))
            member = self.members[int(self.np_random.integers(len(self.members)))]
            eps = int(self.np_random.integers(self.keeper_eps_range[0], self.keeper_eps_range[1] + 1))
            self.night = ShadeNight(map_seed, member, eps, self.districts)
            if self.night.begin():  # a night with no Shade decision at all would be an empty episode: redraw
                break
        return self._flat(), {"map_seed": map_seed, "member": member.name, "keeper_eps": eps}

    def step(self, action):
        assert self.night is not None, "call reset() first"
        r, pending = self.night.decide(np.asarray(action).reshape(-1))
        done = not pending
        info: Dict[str, object] = {}
        if done:
            info = {k: float(v) for k, v in self.night.metrics.items()}
            obs = np.zeros(self.dim, dtype=np.float32)  # never acted on: SAME_STEP autoreset replaces it
        else:
            obs = self._flat()
        return obs, r, done, False, info
