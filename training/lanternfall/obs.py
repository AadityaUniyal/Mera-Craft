"""Observation builder (docs/SIM_SPEC.md §Observation). Mirrors apps/web/lib/sim/obs.ts."""

from __future__ import annotations

import numpy as np

from .sim import GRID, SPEC, Sim, walkable

OBS_DIM: int = SPEC["obs"]["dim"]
_RANGE: int = SPEC["obs"]["ray_range"]
_DIRS = [tuple(d) for d in SPEC["obs"]["ray_dirs"]]
_MAX_LIGHT: int = SPEC["lantern"]["max_light"]


def is_rival(lantern, team: int) -> bool:
    return lantern.owner >= 0 and lantern.owner != team and lantern.light > 0


def is_target(lantern, team: int) -> bool:
    return (not is_rival(lantern, team)) and (lantern.owner != team or lantern.light < _MAX_LIGHT)


def observe(sim: Sim, i: int) -> np.ndarray:
    me = sim.lighters[i]
    other = sim.lighters[1 - i]
    team = me.team
    out = []

    # 1. rays
    for dx, dy in _DIRS:
        wall = cart = target = rival = shade = lighter = 0
        for k in range(1, _RANGE + 1):
            x, y = me.x + dx * k, me.y + dy * k
            if not walkable(sim.grid, x, y):
                wall = k
                break
            if cart == 0 and any(c.x == x and c.y == y and c.stock > 0 for c in sim.carts):
                cart = k
            if target == 0 and any(l.x == x and l.y == y and is_target(l, team) for l in sim.lanterns):
                target = k
            if rival == 0 and any(l.x == x and l.y == y and is_rival(l, team) for l in sim.lanterns):
                rival = k
            if shade == 0 and any(s.x == x and s.y == y for s in sim.shades):
                shade = k
            if lighter == 0 and other.x == x and other.y == y:
                lighter = k
        for v in (wall, cart, target, rival, shade, lighter):
            out.append(v / _RANGE if v else 1.0)

    # 2. scalars
    n = max(1, len(sim.lanterns))
    own_lit = sum(1 for l in sim.lanterns if l.light > 0 and l.owner == team)
    rival_lit = sum(1 for l in sim.lanterns if is_rival(l, team))
    out += [
        me.carry / SPEC["max_carry"],
        1.0 if me.stun > 0 else 0.0,
        sim.tick / SPEC["ticks_per_night"],
        own_lit / n,
        rival_lit / n,
        1.0 if sim.coop else 0.0,
        other.carry / SPEC["max_carry"],
    ]

    # 3. nearest vectors
    groups = [
        [(c.x, c.y) for c in sim.carts if c.stock > 0],
        [(l.x, l.y) for l in sim.lanterns if is_target(l, team) or is_rival(l, team)],
        [(s.x, s.y) for s in sim.shades],
    ]
    for pts in groups:
        best = None
        best_d = None
        for px, py in pts:
            d = (px - me.x) ** 2 + (py - me.y) ** 2
            if best_d is None or d < best_d:
                best, best_d = (px, py), d
        if best is None:
            out += [0.0, 0.0, 0.0]
        else:
            out += [(best[0] - me.x) / GRID, (best[1] - me.y) / GRID, 1.0]

    arr = np.asarray(out, dtype=np.float32)
    assert arr.shape == (OBS_DIM,)
    return arr
