"""Observation v2 (docs/SIM_SPEC_V2.md §Observation). Mirrors apps/web/lib/sim2/obs.ts.

Every role sees the same layout: an egocentric (2R+1)×(2R+1) patch with 18
channels around its own cell, then 20 scalars, then 3 far-away vectors. The
patch is local, so one network works on any world size (1, 2 or 3 districts).

Values are computed in float64 and rounded to float32 at the end.
"""

from __future__ import annotations

from typing import Dict, Tuple

import numpy as np

from ..obs import is_rival, is_target
from .sim import LADDER, RAMP, SPEC, VOID, WALKABLE, WATER, Sim

R: int = SPEC["obs"]["radius"]
P: int = 2 * R + 1
CHANNELS = SPEC["obs"]["channels"]
N_CH = len(CHANNELS)
N_SCALARS = len(SPEC["obs"]["scalars"])
OBS_DIM: int = N_CH * P * P + N_SCALARS + 3 * len(SPEC["obs"]["far_vectors"])
ROLES = ("lighter", "shade", "thief", "merchant")
(
    C_OUT, C_BLOCKED, C_WATER, C_HEIGHT, C_CONN, C_LOWN, C_LOTHER, C_LUNLIT, C_CART,
    C_ALLY, C_RIVAL, C_SHADE, C_THIEF, C_MERCHANT, C_LIT, C_SMOKE, C_LURE, C_PING,
) = range(18)


def _static(sim: Sim) -> np.ndarray:
    cached = getattr(sim, "_obs_static", None)
    if cached is not None:
        return cached
    s = sim.size
    out = np.zeros((5, s + 2 * R, s + 2 * R))
    out[0, :, :] = 1.0  # out of bounds unless overwritten
    out[1, :, :] = 1.0
    for y in range(s):
        for x in range(s):
            c = sim.grid[y][x]
            py, px = y + R, x + R
            out[0, py, px] = 1.0 if c == VOID else 0.0
            out[1, py, px] = 0.0 if c in WALKABLE else 1.0
            out[2, py, px] = 1.0 if c == WATER else 0.0
            out[3, py, px] = sim.height[y][x] / 2.0
            out[4, py, px] = 1.0 if c == LADDER else (0.5 if c == RAMP else 0.0)
    sim._obs_static = out
    return out


def _dynamic(sim: Sim) -> Dict[str, np.ndarray]:
    cached = getattr(sim, "_obs_dyn", None)
    if cached is not None and cached[0] == sim.tick:
        return cached[1]
    s = sim.size
    shape = (s + 2 * R, s + 2 * R)
    max_light = SPEC["lantern"]["max_light"]
    d = {
        "lan_light": np.zeros(shape),
        "lan_owner": np.full(shape, -1, dtype=np.int64),
        "lan_unlit": np.zeros(shape),
        "cart": np.zeros(shape),
        "shade": np.zeros(shape),
        "thief": np.zeros(shape),
        "merchant": np.zeros(shape),
        "lit": np.zeros(shape),
        "smoke": np.zeros(shape),
        "lure": np.zeros(shape),
        "ping": np.zeros(shape),
        "lighters_all": np.zeros(shape),
    }
    teams = {}
    for l in sim.lanterns:
        if l.light > 0 and l.owner >= 0:
            d["lan_light"][l.y + R, l.x + R] = l.light / max_light
            d["lan_owner"][l.y + R, l.x + R] = l.owner
        elif l.light == 0:
            d["lan_unlit"][l.y + R, l.x + R] = 1.0
    for c in sim.carts:
        d["cart"][c.y + R, c.x + R] = c.stock / SPEC["cart"]["max_stock"]
    for lt in sim.lighters:
        plane = teams.setdefault(lt.team, np.zeros(shape))
        plane[lt.y + R, lt.x + R] += 1.0
        d["lighters_all"][lt.y + R, lt.x + R] += 1.0
    for sh in sim.shades:
        d["shade"][sh.y + R, sh.x + R] += 1.0
    if sim.thief is not None:
        d["thief"][sim.thief.y + R, sim.thief.x + R] = 1.0
    if sim.merchant is not None:
        d["merchant"][sim.merchant.y + R, sim.merchant.x + R] = 1.0
    lit = sim.lit_grid()
    d["lit"][R : R + s, R : R + s] = np.array(lit, dtype=np.float64)
    for sm in sim.smokes:
        y0, y1 = max(0, sm.y - 1), min(s, sm.y + 2)
        x0, x1 = max(0, sm.x - 1), min(s, sm.x + 2)
        d["smoke"][y0 + R : y1 + R, x0 + R : x1 + R] = 1.0
    for lu in sim.lures:
        d["lure"][lu.y + R, lu.x + R] = 1.0
    for pg in sim.pings:
        d["ping"][pg.y + R, pg.x + R] = 1.0
    d["teams"] = teams
    sim._obs_dyn = (sim.tick, d)
    return d


def _viewer(sim: Sim, role: str, idx: int) -> Tuple[object, int]:
    if role == "lighter":
        return sim.lighters[idx], sim.lighters[idx].team
    if role == "shade":
        return sim.shades[idx], -1
    if role == "thief":
        return sim.thief, -1
    if role == "merchant":
        return sim.merchant, -1
    raise ValueError(role)


def observe(sim: Sim, role: str, idx: int = 0) -> np.ndarray:
    me, team = _viewer(sim, role, idx)
    st = _static(sim)
    dy = _dynamic(sim)
    x, y = me.x, me.y
    win = (slice(y, y + P), slice(x, x + P))  # padded coords: cell (x, y) sits at (x+R, y+R)
    patch = np.zeros((N_CH, P, P))
    patch[0:5] = st[:, win[0], win[1]]

    lan_light = dy["lan_light"][win]
    lan_owner = dy["lan_owner"][win]
    if role == "lighter":
        patch[C_LOWN] = np.where(lan_owner == team, lan_light, 0.0)
        patch[C_LOTHER] = np.where((lan_owner >= 0) & (lan_owner != team), lan_light, 0.0)
        own_team = dy["teams"].get(team)
        allies = own_team[win].copy() if own_team is not None else np.zeros((P, P))
        allies[R, R] -= 1.0  # not yourself
        rivals = dy["lighters_all"][win] - (own_team[win] if own_team is not None else 0.0)
        patch[C_ALLY] = np.minimum(allies, 2.0) / 2.0
        patch[C_RIVAL] = np.minimum(rivals, 2.0) / 2.0
    else:
        patch[C_LOTHER] = lan_light
        patch[C_RIVAL] = np.minimum(dy["lighters_all"][win], 2.0) / 2.0
    patch[C_LUNLIT] = dy["lan_unlit"][win]
    patch[C_CART] = dy["cart"][win]
    shades = dy["shade"][win].copy()
    if role == "shade":
        shades[R, R] -= 1.0
    patch[C_SHADE] = np.minimum(shades, 2.0) / 2.0
    patch[C_THIEF] = dy["thief"][win]
    patch[C_MERCHANT] = dy["merchant"][win]
    if role == "thief":
        patch[C_THIEF, R, R] = 0.0
    if role == "merchant":
        patch[C_MERCHANT, R, R] = 0.0
    patch[C_LIT] = dy["lit"][win]
    smoke = dy["smoke"][win]
    patch[C_SMOKE] = smoke
    if smoke[R, R] == 0.0:  # outside smoke you cannot see into it
        hidden = smoke > 0.0
        for ch in (C_RIVAL, C_SHADE, C_THIEF):
            patch[ch][hidden] = 0.0
    patch[C_LURE] = dy["lure"][win]
    patch[C_PING] = dy["ping"][win]

    # scalars
    T = SPEC["ticks_per_night"]
    n_l = max(1, len(sim.lanterns))
    sc = np.zeros(N_SCALARS)
    if role == "lighter":
        sc[0] = me.carry / SPEC["max_carry"]
        sc[1] = 1.0 if me.stun > 0 else 0.0
    elif role == "thief":
        sc[0] = me.carry / SPEC["thief"]["max_carry"]
        sc[1] = 1.0 if me.stun > 0 else 0.0
    elif role == "shade":
        sc[1] = 1.0 if me.sated > 0 else 0.0
    sc[2] = sim.tick / T
    if role == "lighter":
        sc[3] = sim.team_lit(team) / n_l
        sc[4] = sum(1 for l in sim.lanterns if l.light > 0 and l.owner >= 0 and l.owner != team) / n_l
        if me.tool > 0:
            sc[4 + me.tool] = 1.0
        sc[9] = me.charges / 5.0
    else:
        sc[4] = sum(1 for l in sim.lanterns if l.light > 0 and l.owner >= 0) / n_l
    sc[10] = sim.height[y][x] / 2.0
    sc[11 + ROLES.index(role)] = 1.0
    if sim.merchant is not None:
        sc[14 + sim.merchant.offer] = 1.0
        sc[19] = sim.merchant.price / 2.0

    # far vectors: nearest by squared Euclidean distance, ties to the earlier index
    s = sim.size

    def nearest(points):
        best, bd = None, None
        for px, py in points:
            dd = (px - x) ** 2 + (py - y) ** 2
            if bd is None or dd < bd:
                best, bd = (px, py), dd
        return [0.0, 0.0, 0.0] if best is None else [(best[0] - x) / s, (best[1] - y) / s, 1.0]

    carts = [(c.x, c.y) for c in sim.carts if c.stock > 0]
    if role == "lighter":
        lans = [(l.x, l.y) for l in sim.lanterns if is_target(l, team) or is_rival(l, team)]
    else:
        lans = [(l.x, l.y) for l in sim.lanterns if l.light > 0]
    shs = [(o.x, o.y) for k, o in enumerate(sim.shades) if not (role == "shade" and k == idx)]
    far = nearest(carts) + nearest(lans) + nearest(shs)

    return np.concatenate([patch.reshape(-1), sc, np.array(far)]).astype(np.float32)
