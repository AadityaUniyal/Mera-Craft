"""Baseline brains (docs/SIM_SPEC.md §Baseline brains). Mirrors apps/web/lib/sim/brains.ts.

- RandomBrain: uniform over the 6 actions. The floor of every comparison.
- ScriptedBrain: a map-aware greedy forager. It reads the true sim state (BFS
  pathing), so it is a *strong* baseline, not a strawman. With eps_pct > 0 it
  doubles as the Keeper proxy used to stand in for a human during training.
"""

from __future__ import annotations

from .obs import is_rival, is_target
from .sim import (
    ACT_INTERACT,
    ACT_STAY,
    INF,
    N_ACTIONS,
    NEIGHBOURS,
    SPEC,
    Rng,
    Sim,
    bfs,
    walkable,
)


def brain_seed(seed: int, lighter_index: int) -> int:
    return seed * 31 + lighter_index + 1


class RandomBrain:
    name = "random"

    def __init__(self, seed: int, lighter_index: int) -> None:
        self.rng = Rng(brain_seed(seed, lighter_index))

    def act(self, sim: Sim, i: int) -> int:
        return self.rng.int(N_ACTIONS)


class ScriptedBrain:
    name = "scripted"

    def __init__(self, seed: int, lighter_index: int, eps_pct: int = 0) -> None:
        self.rng = Rng(brain_seed(seed, lighter_index))
        self.eps_pct = eps_pct

    def act(self, sim: Sim, i: int) -> int:
        if self.rng.int(100) < self.eps_pct:
            return self.rng.int(N_ACTIONS)
        me = sim.lighters[i]
        if me.stun > 0:
            return ACT_STAY
        grid = sim.grid

        # Flee: a Shade within Manhattan 2 and we are not standing in light.
        lit = sim.lit_grid()
        if sim.shades and not lit[me.y][me.x]:
            def safety(x: int, y: int) -> int:
                return min(abs(s.x - x) + abs(s.y - y) for s in sim.shades)

            here = safety(me.x, me.y)
            if here <= 2:
                best_a, best_v = ACT_STAY, here
                for a, (dx, dy) in enumerate(NEIGHBOURS, start=1):
                    nx, ny = me.x + dx, me.y + dy
                    if walkable(grid, nx, ny):
                        v = safety(nx, ny)
                        if v > best_v:
                            best_a, best_v = a, v
                if best_a != ACT_STAY:
                    return best_a

        cart_here = sim.cart_at(me.x, me.y)
        if cart_here is not None and cart_here.stock > 0 and me.carry < SPEC["max_carry"]:
            return ACT_INTERACT
        lantern_here = sim.lantern_at(me.x, me.y)
        if lantern_here is not None and me.carry > 0 and (
            is_target(lantern_here, me.team) or is_rival(lantern_here, me.team)
        ):
            return ACT_INTERACT

        reach = bfs((me.x, me.y), lambda x, y: walkable(grid, x, y))

        def nearest(points):
            best, best_d = None, INF
            for px, py in points:
                d = reach[py][px]
                if d < best_d:
                    best, best_d = (px, py), d
            return best, best_d

        cart, cart_d = nearest([(c.x, c.y) for c in sim.carts if c.stock > 0]) if me.carry < SPEC["max_carry"] else (None, INF)
        lantern, lantern_d = (
            nearest([(l.x, l.y) for l in sim.lanterns if is_target(l, me.team) or is_rival(l, me.team)])
            if me.carry > 0
            else (None, INF)
        )
        if lantern is not None and (cart is None or lantern_d <= cart_d):
            goal = lantern
        elif cart is not None:
            goal = cart
        else:
            return ACT_STAY

        dist = bfs(goal, lambda x, y: walkable(grid, x, y))
        best_d = dist[me.y][me.x]
        best_a = ACT_STAY
        for a, (dx, dy) in enumerate(NEIGHBOURS, start=1):
            nx, ny = me.x + dx, me.y + dy
            if walkable(grid, nx, ny) and dist[ny][nx] < best_d:
                best_d, best_a = dist[ny][nx], a
        return best_a
