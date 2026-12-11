"""Scripted baseline brains for every v2 role (docs/SIM_SPEC_V2.md §Baseline brains).
Mirrors apps/web/lib/sim2/brains.ts.

They read the true sim state and path with BFS, so they are strong baselines and
the yardstick every trained policy has to beat. Each brain owns its own RNG.
"""

from __future__ import annotations

from typing import List, Optional, Sequence, Tuple

from ..obs import is_rival, is_target
from ..sim import INF, NEIGHBOURS, Rng
from .sim import (
    ACT_INTERACT,
    ACT_PING,
    ACT_STAY,
    ACT_TOOL,
    N_LIGHTER_ACTIONS,
    N_THIEF_ACTIONS,
    SPEC,
    TOOL_BELL,
    TOOL_HOOK,
    TOOL_OIL,
    TOOL_SMOKE,
    Sim,
    bfs_multi,
    manhattan,
)

SLOT_SHADES = 100
SLOT_THIEF = 200
SLOT_MERCHANT = 300


def brain_seed(seed: int, slot: int) -> int:
    return seed * 31 + slot + 1


def step_toward(sim: Sim, x: int, y: int, goal: Tuple[int, int], dist) -> int:
    """First move from (x, y) on a shortest path to goal, given dist = BFS from (x, y).

    Walk back from the goal through cells whose distance drops by one, scanning
    neighbours in N, S, E, W order, until reaching a cell at distance 1.
    """
    gx, gy = goal
    if dist[gy][gx] in (0, INF):
        return ACT_STAY
    cx, cy = gx, gy
    while dist[cy][cx] > 1:
        for d, (dx, dy) in enumerate(NEIGHBOURS):
            px, py = cx + dx, cy + dy
            if 0 <= px < sim.size and 0 <= py < sim.size and dist[py][px] == dist[cy][cx] - 1:
                # the reverse move (p -> c) must be legal; the rule is symmetric
                back = d ^ 1  # N<->S, E<->W in NEIGHBOURS order
                if sim.lmask[py][px][back]:
                    cx, cy = px, py
                    break
        else:
            return ACT_STAY  # unreachable in a consistent BFS; never loop forever
    for d, (dx, dy) in enumerate(NEIGHBOURS):
        if x + dx == cx and y + dy == cy:
            return d + 1
    return ACT_STAY


def bfs_goals(sim: Sim, start: Tuple[int, int], groups: Sequence[Sequence[Tuple[int, int]]]):
    """Layered BFS from start (lighter movement rules) that stops at the first layer
    holding any goal, or after search_depth layers. Among goals in that layer it picks the lowest group, then the
    lowest index within the group. Returns (dist, goal or None); dist is exact for
    every cell up to that layer, which is all step_toward needs."""
    goal_at = {}
    for g, pts in enumerate(groups):
        for k, p in enumerate(pts):
            if p not in goal_at:
                goal_at[p] = (g, k)
    size = sim.size
    dist = [[INF] * size for _ in range(size)]
    sx, sy = start
    dist[sy][sx] = 0
    frontier = [start]
    d = 0
    depth = SPEC["brain"]["search_depth"]
    while frontier and d <= depth:
        found = [goal_at[c] for c in frontier if c in goal_at]
        if found:
            g, k = min(found)
            return dist, groups[g][k]
        nxt = []
        for x, y in frontier:
            m = sim.lmask[y][x]
            for di, (dx, dy) in enumerate(NEIGHBOURS):
                if m[di]:
                    nx, ny = x + dx, y + dy
                    if dist[ny][nx] == INF:
                        dist[ny][nx] = d + 1
                        nxt.append((nx, ny))
        frontier = nxt
        d += 1
    return dist, None


def nearest_by_dist(dist, points: Sequence[Tuple[int, int]]):
    best, best_d = None, INF
    for px, py in points:
        d = dist[py][px]
        if d < best_d:
            best, best_d = (px, py), d
    return best, best_d


def flee_move(sim: Sim, x: int, y: int, threats: Sequence[Tuple[int, int]], mask) -> int:
    def safety(ax: int, ay: int) -> int:
        return min(abs(tx - ax) + abs(ty - ay) for tx, ty in threats)

    best_a, best_v = ACT_STAY, safety(x, y)
    for d, (dx, dy) in enumerate(NEIGHBOURS):
        if mask[y][x][d]:
            v = safety(x + dx, y + dy)
            if v > best_v:
                best_a, best_v = d + 1, v
    return best_a


class RandomLighter:
    name = "random"

    def __init__(self, seed: int, i: int) -> None:
        self.rng = Rng(brain_seed(seed, i))

    def act(self, sim: Sim, i: int) -> int:
        return self.rng.int(N_LIGHTER_ACTIONS)


class ScriptedLighter:
    name = "scripted"

    def __init__(self, seed: int, i: int, eps_pct: int = 0) -> None:
        self.rng = Rng(brain_seed(seed, i))
        self.eps_pct = eps_pct

    def act(self, sim: Sim, i: int) -> int:
        if self.rng.int(100) < self.eps_pct:
            return self.rng.int(N_LIGHTER_ACTIONS)
        me = sim.lighters[i]
        if me.stun > 0:
            return ACT_STAY
        max_carry = SPEC["max_carry"]
        shade_d = min((manhattan(s, me) for s in sim.shades), default=INF)

        # defensive tools
        if me.tool in (TOOL_BELL, TOOL_SMOKE) and shade_d <= 3:
            return ACT_TOOL
        # flee a close Shade unless standing in light
        lit = sim.lit_now()
        if shade_d <= 2 and not lit[me.y][me.x]:
            a = flee_move(sim, me.x, me.y, [(s.x, s.y) for s in sim.shades], sim.lmask)
            if a != ACT_STAY:
                return a
        # cell actions
        cart = sim.cart_at(me.x, me.y)
        if cart is not None and cart.stock > 0 and me.carry < max_carry:
            return ACT_INTERACT
        lantern = sim.lantern_at(me.x, me.y)
        if lantern is not None and me.carry > 0 and (is_target(lantern, me.team) or is_rival(lantern, me.team)):
            return ACT_INTERACT
        # scare a thief holding embers
        th = sim.thief
        if th is not None and th.stun == 0 and th.carry > 0 and manhattan(th, me) <= 1:
            return ACT_INTERACT
        # hook a target lantern from range; oil a bright own lantern
        if me.tool == TOOL_HOOK and me.carry > 0:
            l = sim.nearest_lantern(me.x, me.y, SPEC["tools"]["hook_reach"])
            if l is not None and (is_target(l, me.team) or is_rival(l, me.team)):
                return ACT_TOOL
        if me.tool == TOOL_OIL:
            l = sim.nearest_lantern(me.x, me.y, 1)
            if l is not None and l.owner == me.team and l.light >= 4 and l.oil == 0:
                return ACT_TOOL
        # buy when next to the merchant with embers to spare
        m = sim.merchant
        if m is not None and me.tool == 0 and manhattan(m, me) <= 1 and me.carry >= m.price + 1:
            return ACT_INTERACT
        # path to the nearest goal: a target lantern (if carrying) wins ties over a stocked cart (if room)
        lans = [(l.x, l.y) for l in sim.lanterns if is_target(l, me.team) or is_rival(l, me.team)] if me.carry > 0 else []
        carts = [(c.x, c.y) for c in sim.carts if c.stock > 0] if me.carry < max_carry else []
        dist, goal = bfs_goals(sim, (me.x, me.y), [lans, carts])
        if goal is None:
            return ACT_STAY
        return step_toward(sim, me.x, me.y, goal, dist)


class ShadeTeam:
    """One brain for all Shades: they share the chase fields, like shared policy weights later."""

    name = "scripted-shades"

    def __init__(self, seed: int) -> None:
        self.rng = Rng(brain_seed(seed, SLOT_SHADES))

    def act(self, sim: Sim) -> List[int]:
        sh = SPEC["shade"]
        acts = [ACT_STAY] * len(sim.shades)
        if sim.tick % sh["move_every"] != 0 or not sim.shades:
            return acts
        lit = sim.lit_now()
        sources = [(lt.x, lt.y) for lt in sim.lighters if lt.stun == 0 and not sim.smoked(lt.x, lt.y)]
        field = bfs_multi(sim.size, sources, sim.smask, lit, sh["sense_radius"]) if sources else None
        lure = bfs_multi(sim.size, [(l.x, l.y) for l in sim.lures], sim.smask, lit, sh["lure_radius"]) if sim.lures else None
        for k, s in enumerate(sim.shades):
            if s.sated > 0:
                continue
            r = self.rng.int(100)
            if r < sh["random_move_pct"]:
                acts[k] = 1 + self.rng.int(4)
                continue
            f = lure if lure is not None and lure[s.y][s.x] <= sh["lure_radius"] else field
            if f is None:
                continue
            best = f[s.y][s.x]
            for d, (dx, dy) in enumerate(NEIGHBOURS):
                if sim.smask[s.y][s.x][d] and not lit[s.y + dy][s.x + dx] and f[s.y + dy][s.x + dx] < best:
                    best = f[s.y + dy][s.x + dx]
                    acts[k] = d + 1
        return acts


class ScriptedThief:
    name = "scripted-thief"

    def __init__(self, seed: int, eps_pct: int = 10) -> None:
        self.rng = Rng(brain_seed(seed, SLOT_THIEF))
        self.eps_pct = eps_pct

    def act(self, sim: Sim) -> int:
        if self.rng.int(100) < self.eps_pct:
            return self.rng.int(N_THIEF_ACTIONS)
        th = sim.thief
        if th is None or th.stun > 0:
            return ACT_STAY
        ts = SPEC["thief"]
        m = sim.merchant
        if th.carry > 0 and m is not None and manhattan(m, th) <= 1:
            return ACT_INTERACT  # sell
        if th.carry < ts["max_carry"]:
            for i, lt in enumerate(sim.lighters):
                if manhattan(lt, th) <= 1 and lt.carry > 0 and lt.stun == 0 and sim.alone(i):
                    return ACT_INTERACT  # steal
        close = [(lt.x, lt.y) for lt in sim.lighters if manhattan(lt, th) <= ts["flee_radius"]]
        if close:
            a = flee_move(sim, th.x, th.y, close, sim.lmask)
            if a != ACT_STAY:
                return a
        cart = sim.cart_at(th.x, th.y)
        if cart is not None and cart.stock > 0 and th.carry < ts["max_carry"]:
            return ACT_INTERACT
        if th.carry >= ts["max_carry"]:
            if m is None:
                return ACT_STAY
            # stand next to the merchant: aim for the nearest reachable neighbour cell
            goals = [(m.x + dx, m.y + dy) for dx, dy in NEIGHBOURS if 0 <= m.x + dx < sim.size and 0 <= m.y + dy < sim.size]
        else:
            goals = [
                (c.x, c.y)
                for c in sim.carts
                if c.stock > 0 and all(abs(lt.x - c.x) + abs(lt.y - c.y) > ts["flee_radius"] for lt in sim.lighters)
            ]
        dist, goal = bfs_goals(sim, (th.x, th.y), [goals])
        if goal is None:
            return ACT_STAY
        return step_toward(sim, th.x, th.y, goal, dist)


class ScriptedMerchant:
    name = "scripted-merchant"

    def __init__(self, seed: int) -> None:
        self.rng = Rng(brain_seed(seed, SLOT_MERCHANT))

    def act(self, sim: Sim) -> int:
        if sim.merchant is None or sim.tick % SPEC["merchant"]["move_every"] != 0:
            return ACT_STAY
        if self.rng.int(100) < 50:
            return ACT_STAY
        return 1 + self.rng.int(4)


class Cast:
    """Scripted brains for every unit that is not controlled from outside."""

    def __init__(self, sim: Sim, seed: int, lighter_eps: Optional[Sequence[int]] = None) -> None:
        eps = list(lighter_eps) if lighter_eps is not None else [0] * len(sim.lighters)
        self.lighters = [ScriptedLighter(seed, i, eps[i]) for i in range(len(sim.lighters))]
        self.shades = ShadeTeam(seed)
        self.thief = ScriptedThief(seed) if sim.thief is not None else None
        self.merchant = ScriptedMerchant(seed) if sim.merchant is not None else None

    def actions(self, sim: Sim, overrides: Optional[dict] = None):
        """Actions for every unit; overrides maps lighter index -> action for externally controlled lighters."""
        overrides = overrides or {}
        la = [overrides[i] if i in overrides else b.act(sim, i) for i, b in enumerate(self.lighters)]
        sa = self.shades.act(sim)
        ta = self.thief.act(sim) if self.thief is not None else ACT_STAY
        ma = self.merchant.act(sim) if self.merchant is not None else ACT_STAY
        return la, sa, ta, ma


__all__ = [
    "ACT_PING",
    "Cast",
    "RandomLighter",
    "ScriptedLighter",
    "ScriptedMerchant",
    "ScriptedThief",
    "ShadeTeam",
    "brain_seed",
]
