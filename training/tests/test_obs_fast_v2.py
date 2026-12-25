"""The fast v2 observe() must match the original loop implementation bit for bit.

reference_observe below is the observe() of training/lanternfall/v2/obs.py as it
was before the numpy rewrite, copied verbatim except for:
  * names (_static -> _ref_static, _dynamic -> _ref_dynamic, observe -> reference_observe);
  * its caches live in the test-owned _REF_CACHE dict instead of on the sim, so
    the reference never sees (or touches) the fast version's sim attributes.
Do not "fix" or optimise it: it is the frozen definition of the expected output.
"""

from __future__ import annotations

import copy
import random
from typing import Dict, List, Set, Tuple

import numpy as np
import pytest

from lanternfall.obs import is_rival, is_target
from lanternfall.v2 import Cast, Sim, observe
from lanternfall.v2.obs import N_CH, OBS_DIM, P
from lanternfall.v2.sim import LADDER, RAMP, SPEC, VOID, WALKABLE, WATER, Timed

# ---- frozen reference ------------------------------------------------------------
R: int = SPEC["obs"]["radius"]
N_SCALARS = len(SPEC["obs"]["scalars"])
ROLES = ("lighter", "shade", "thief", "merchant")
(
    C_OUT, C_BLOCKED, C_WATER, C_HEIGHT, C_CONN, C_LOWN, C_LOTHER, C_LUNLIT, C_CART,
    C_ALLY, C_RIVAL, C_SHADE, C_THIEF, C_MERCHANT, C_LIT, C_SMOKE, C_LURE, C_PING,
) = range(18)

_REF_CACHE: Dict[Tuple[int, str], object] = {}  # (id(sim), "static" | "dyn") -> cached value


def _ref_static(sim: Sim) -> np.ndarray:
    cached = _REF_CACHE.get((id(sim), "static"))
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
    _REF_CACHE[(id(sim), "static")] = out
    return out


def _ref_dynamic(sim: Sim) -> Dict[str, np.ndarray]:
    cached = _REF_CACHE.get((id(sim), "dyn"))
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
    _REF_CACHE[(id(sim), "dyn")] = (sim.tick, d)
    return d


def _ref_viewer(sim: Sim, role: str, idx: int) -> Tuple[object, int]:
    if role == "lighter":
        return sim.lighters[idx], sim.lighters[idx].team
    if role == "shade":
        return sim.shades[idx], -1
    if role == "thief":
        return sim.thief, -1
    if role == "merchant":
        return sim.merchant, -1
    raise ValueError(role)


def reference_observe(sim: Sim, role: str, idx: int = 0) -> np.ndarray:
    me, team = _ref_viewer(sim, role, idx)
    st = _ref_static(sim)
    dy = _ref_dynamic(sim)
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
    if role == "shade":  # amendment 2026-12-14: prey within sense_radius, drainable lanterns, other Shades
        r = SPEC["shade"]["sense_radius"]
        prey = [(lt.x, lt.y) for lt in sim.lighters if lt.carry > 0 and lt.stun == 0 and (lt.x - x) ** 2 + (lt.y - y) ** 2 <= r * r]
        food = [(l.x, l.y) for l in sim.lanterns if 0 < l.light <= SPEC["lantern"]["dim_light"]]
        far = nearest(prey) + nearest(food) + nearest(shs)
    else:
        far = nearest(carts) + nearest(lans) + nearest(shs)

    return np.concatenate([patch.reshape(-1), sc, np.array(far)]).astype(np.float32)


# ---- comparison helpers ------------------------------------------------------------
_PATCH = N_CH * P * P
_TOOL_CHARGES: List[int] = SPEC["tools"]["charges"]


def _viewers(sim: Sim) -> List[Tuple[str, int]]:
    out = [("lighter", i) for i in range(len(sim.lighters))]
    out += [("shade", k) for k in range(len(sim.shades))]
    if sim.thief is not None:
        out.append(("thief", 0))
    if sim.merchant is not None:
        out.append(("merchant", 0))
    return out


def _smoked_cells(sim: Sim) -> Set[Tuple[int, int]]:
    """In-map cells (x, y) covered by any smoke cloud (its clipped 3x3 square)."""
    s = sim.size
    return {
        (x, y)
        for sm in sim.smokes
        for y in range(max(0, sm.y - 1), min(s, sm.y + 2))
        for x in range(max(0, sm.x - 1), min(s, sm.x + 2))
    }


def _hidden_units(sim: Sim, role: str, idx: int, smoked: Set[Tuple[int, int]]) -> List[Tuple[int, int, int]]:
    """(channel, dx, dy) of every unit smoke must hide from this viewer: one the viewer would
    otherwise see in the rival, Shade or thief channel, standing in a smoked cell of its
    window while the viewer itself stands outside smoke."""
    me, team = _ref_viewer(sim, role, idx)
    if (me.x, me.y) in smoked:
        return []
    units = [(C_RIVAL, lt) for lt in sim.lighters if role != "lighter" or lt.team != team]
    units += [(C_SHADE, sh) for k, sh in enumerate(sim.shades) if not (role == "shade" and k == idx)]
    if sim.thief is not None and role != "thief":
        units.append((C_THIEF, sim.thief))
    return [
        (ch, u.x - me.x, u.y - me.y)
        for ch, u in units
        if abs(u.x - me.x) <= R and abs(u.y - me.y) <= R and (u.x, u.y) in smoked
    ]


def _assert_same(sim: Sim, stats: Dict[str, int]) -> None:
    smoked = _smoked_cells(sim)
    for role, idx in _viewers(sim):
        fast = observe(sim, role, idx)
        again = observe(sim, role, idx)  # cached repeat within the tick
        ref = reference_observe(sim, role, idx)
        assert fast.dtype == np.float32 and fast.shape == (OBS_DIM,)
        if not np.array_equal(fast, ref):
            bad = np.flatnonzero(fast != ref)
            raise AssertionError(f"tick {sim.tick} {role}[{idx}]: {len(bad)} values differ, first at {bad[:8].tolist()}")
        assert np.array_equal(again, ref)
        # coverage bookkeeping: make sure the interesting channels actually occurred
        smoke = ref[C_SMOKE * P * P : (C_SMOKE + 1) * P * P]
        stats["smoke_seen"] += int(smoke.any())
        for ch, dx, dy in _hidden_units(sim, role, idx, smoked):
            # a unit really stood in smoke seen from outside: the hiding path had something to remove
            assert ref[ch * P * P + (R + dy) * P + (R + dx)] == 0.0
            stats["hidden"] += 1
        stats["ping_seen"] += int(ref[C_PING * P * P : (C_PING + 1) * P * P].any())
        stats["checks"] += 1


def _run_night(districts: int, seed: int, teams: Tuple[int, ...], stats: Dict[str, int], npcs: bool = True) -> None:
    """One full night: scripted cast, random lighter overrides and free tools; compare on random ticks."""
    _REF_CACHE.clear()
    rng = random.Random(seed * 31 + districts)
    sim = Sim(seed, districts, teams, thief=npcs, merchant=npcs)
    cast = Cast(sim, seed, [rng.randrange(0, 40) for _ in teams])
    while not sim.done:
        # Skip ticks at random so the fast version's buffer must clear cells left from unobserved ticks.
        if sim.tick < 3 or rng.random() < 0.2:
            _assert_same(sim, stats)
            stats["smokes"] += len(sim.smokes)
            stats["lures"] += len(sim.lures)
            stats["pings"] += len(sim.pings)
        overrides = {}
        for i, lt in enumerate(sim.lighters):
            if rng.random() < 0.05 and lt.tool == 0:
                lt.tool = rng.randrange(1, len(_TOOL_CHARGES))  # hand out tools to force bells, smoke, oil, hooks
                lt.charges = _TOOL_CHARGES[lt.tool]
            u = rng.random()
            if u < 0.10:
                overrides[i] = 6  # use tool
            elif u < 0.15:
                overrides[i] = 7  # ping
            elif u < 0.25:
                overrides[i] = rng.randrange(8)
        sim.step(*cast.actions(sim, overrides))
    _assert_same(sim, stats)  # the final (dawn) state


@pytest.mark.parametrize(
    "districts,seeds,teams,npcs",
    [
        (1, (0, 1, 50000), (0, 1), True),
        (1, (7,), (0, 1), False),  # no thief, no merchant
        (2, (3, 100000), (0, 1, 0), True),
        (3, (5,), (0, 1, 2, 0), True),
    ],
)
def test_fast_observe_matches_reference(districts, seeds, teams, npcs):
    stats = {k: 0 for k in ("checks", "smokes", "lures", "pings", "smoke_seen", "hidden", "ping_seen")}
    for seed in seeds:
        _run_night(districts, seed, teams, stats, npcs)
    assert stats["checks"] > 0
    # the random overrides must actually exercise smoke, lures and pings
    assert stats["smokes"] > 0 and stats["lures"] > 0 and stats["pings"] > 0
    assert stats["smoke_seen"] > 0 and stats["hidden"] > 0 and stats["ping_seen"] > 0


def test_deepcopied_sim_and_out_of_order_ticks():
    """Caches follow the sim they belong to; a copy stepped separately stays exact."""
    _REF_CACHE.clear()
    sim = Sim(11, 2, (0, 1))
    cast = Cast(sim, 11)
    stats = {k: 0 for k in ("checks", "smokes", "lures", "pings", "smoke_seen", "hidden", "ping_seen")}
    for _ in range(200):
        sim.step(*cast.actions(sim))
    _assert_same(sim, stats)
    twin = copy.deepcopy(sim)
    twin_cast = copy.deepcopy(cast)
    for _ in range(37):
        twin.step(*twin_cast.actions(twin))
    _assert_same(twin, stats)
    _assert_same(sim, stats)  # the original is untouched by the copy's steps


def test_smoke_hides_exactly_rival_shade_and_thief():
    """Pin which channels smoke hides: units in smoke seen from outside vanish from the rival,
    Shade and thief channels, but the merchant (and lanterns, carts, allies) stay visible."""
    _REF_CACHE.clear()
    sim = Sim(0, 1, (0, 1))
    cast = Cast(sim, 0)
    while not sim.shades:  # wait for a Shade to exist
        sim.step(*cast.actions(sim))
    s = sim.size
    me = sim.lighters[0]
    # a smoke cloud 3 cells east or west of lighter 0: it is outside the smoke but sees all of it
    sx = me.x + 3 if me.x + 4 < s else me.x - 3
    sy = min(max(me.y, 1), s - 2)
    assert 1 <= sx <= s - 2 and max(abs(sx - me.x), abs(sy - me.y)) >= 2
    sim.smokes = [Timed(sx, sy, 5)]
    # put one of every kind of unit inside the cloud (observe() does not care about walkability)
    sim.merchant.x, sim.merchant.y = sx, sy
    sim.thief.x, sim.thief.y = sx, sy - 1
    sim.shades[0].x, sim.shades[0].y = sx, sy + 1
    sim.lighters[1].x, sim.lighters[1].y = sx - 1, sy  # the rival
    stats = {k: 0 for k in ("checks", "smokes", "lures", "pings", "smoke_seen", "hidden", "ping_seen")}
    _assert_same(sim, stats)  # bit-identical for every viewer, inside and outside the smoke
    assert stats["hidden"] >= 3  # lighter 0 alone must lose the rival, the Shade and the thief

    ref = reference_observe(sim, "lighter", 0)

    def at(ch: int, x: int, y: int) -> float:
        return float(ref[ch * P * P + (R + y - me.y) * P + (R + x - me.x)])

    assert at(C_SMOKE, sx, sy) == 1.0
    assert at(C_RIVAL, sx - 1, sy) == 0.0
    assert at(C_SHADE, sx, sy + 1) == 0.0
    assert at(C_THIEF, sx, sy - 1) == 0.0
    assert at(C_MERCHANT, sx, sy) == 1.0  # the merchant is never hidden by smoke
    # from inside the cloud everything is visible: the Shade sees the thief next to it
    shade_view = reference_observe(sim, "shade", 0)
    assert shade_view[C_THIEF * P * P + (R - 2) * P + R] == 1.0


@pytest.mark.parametrize("what", ["lantern", "cart"])
def test_moving_a_lantern_or_cart_fails_loudly(what):
    """The fast cache assumes lanterns and carts never move; if one does, observe() must raise
    rather than return stale lantern/cart/lit channels."""
    sim = Sim(2, 1, (0, 1))
    cast = Cast(sim, 2)
    observe(sim, "lighter", 0)  # builds the cache
    sim.step(*cast.actions(sim))
    thing = sim.lanterns[0] if what == "lantern" else sim.carts[0]
    thing.x += 1
    with pytest.raises(RuntimeError, match="moved"):
        observe(sim, "lighter", 0)
