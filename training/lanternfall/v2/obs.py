"""Observation v2 (docs/SIM_SPEC_V2.md §Observation). Mirrors apps/web/lib/sim2/obs.ts.

Every role sees the same layout: an egocentric (2R+1)×(2R+1) patch with 18
channels around its own cell, then 20 scalars, then 3 far-away vectors. The
patch is local, so one network works on any world size (1, 2 or 3 districts).

Values are computed in float64 and rounded to float32 at the end.

Implementation. The output is bit-identical to the original per-cell loops,
which are kept frozen in training/tests/test_obs_fast_v2.py. A small numpy call
costs about as much as a dozen Python statements, so the aim is few of them:
  * A "view" is a lighter team, plus one shared view for Shades, the thief and
    the merchant. Each view has 18 padded map-wide planes that hold its patch
    channels, so a patch is one slice copy plus a centre-cell fix (nobody
    counts themselves). Cell (x, y) sits at padded (y+R, x+R).
  * The planes are float32. Each stored value is either exact (0, 0.5, 1,
    heights, counts) or a single float64 quotient rounded once on storing,
    and the patch only copies them, so this rounds exactly like the
    original's final astype(float32).
  * refresh() reads the sim once per tick into plain Python state; sync(view)
    then updates only the planes of the view being observed (the env observes
    one lighter per step). Terrain never changes. Lantern and cart cells never
    move (checked: a moved one raises): their channels are rewritten only when
    a lantern's light/owner or a cart's stock changed. Unit, smoke, lure and ping channels are sparse: the
    cells a view last wrote are cleared and the new ones written in one go.
"""

from __future__ import annotations

from typing import Dict, List, Optional, Tuple

import numpy as np

from ..obs import _MAX_LIGHT as _TARGET_MAX_LIGHT  # the constant behind is_target()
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

_PATCH_LEN = N_CH * P * P
_MAX_LIGHT = SPEC["lantern"]["max_light"]
_LIT_RADIUS = SPEC["lantern"]["lit_radius"]
_DIM_LIGHT = SPEC["lantern"]["dim_light"]
_CART_MAX = SPEC["cart"]["max_stock"]
_TICKS = SPEC["ticks_per_night"]
_SENSE_R2 = SPEC["shade"]["sense_radius"] ** 2
_DIM_LIGHT = SPEC["lantern"]["dim_light"]

Points = List[Tuple[int, int]]


def _count_value(n: int) -> float:
    """Patch value of n units in a cell (ally, rival and Shade channels): min(n, 2) / 2."""
    return min(n, 2) / 2.0


def _square_cells(xs: np.ndarray, ys: np.ndarray, r: int, s: int, W: int) -> np.ndarray:
    """(n, (2r+1)^2) padded in-plane cells of the in-map square of radius r around each point.

    Off-map cells are replaced by the point's own cell, which is always in the
    square, so setting all of them to 1.0 marks exactly the clipped square.
    """
    d = np.arange(-r, r + 1)
    yy = ys[:, None] + np.repeat(d, len(d))[None, :]
    xx = xs[:, None] + np.tile(d, len(d))[None, :]
    inside = (yy >= 0) & (yy < s) & (xx >= 0) & (xx < s)
    return np.where(inside, (yy + R) * W + (xx + R), ((ys + R) * W + (xs + R))[:, None])


def _nearest(points: Points, x: int, y: int, s: int) -> Tuple[float, float, float]:
    """Far vector to the nearest point by squared Euclidean distance, ties to the earlier index.

    Plain Python: for the few dozen candidates of a night this beats numpy's per-call overhead.
    """
    if not points:
        return (0.0, 0.0, 0.0)
    dd = [(px - x) * (px - x) + (py - y) * (py - y) for px, py in points]
    px, py = points[dd.index(min(dd))]  # index() finds the first minimum
    return ((px - x) / s, (py - y) / s, 1.0)


class _Planes:
    """Per-sim observation state: per-view planes plus what refresh() read from the sim this tick."""

    def __init__(self, sim: Sim) -> None:
        s = sim.size
        self.W = W = s + 2 * R
        self.WW = WW = W * W
        self.teams: List[int] = sorted({lt.team for lt in sim.lighters})
        self.view_of_team: Dict[int, int] = {t: k for k, t in enumerate(self.teams)}
        self.npc_view = len(self.teams)  # the shared view of every non-lighter role
        n_views = len(self.teams) + 1
        self.buf = np.zeros((n_views, N_CH, W, W), dtype=np.float32)
        b = self.buf

        # terrain, identical in every view and never changed again
        grid = np.array(sim.grid, dtype=np.int64)
        height = np.array(sim.height, dtype=np.int64)
        b[:, C_OUT] = 1.0  # out of bounds unless overwritten
        b[:, C_BLOCKED] = 1.0
        inner = (slice(None), slice(R, R + s), slice(R, R + s))
        b[:, C_OUT][inner] = np.where(grid == VOID, 1.0, 0.0)
        b[:, C_BLOCKED][inner] = np.where(np.isin(grid, sorted(WALKABLE)), 0.0, 1.0)
        b[:, C_WATER][inner] = np.where(grid == WATER, 1.0, 0.0)
        b[:, C_HEIGHT][inner] = height / 2.0
        b[:, C_CONN][inner] = np.where(grid == LADDER, 1.0, np.where(grid == RAMP, 0.5, 0.0))

        # lanterns and carts never move
        self.lan_list: Points = [(l.x, l.y) for l in sim.lanterns]
        self.cart_list: Points = [(c.x, c.y) for c in sim.carts]
        lan_x = np.array([p[0] for p in self.lan_list], dtype=np.int64)
        lan_y = np.array([p[1] for p in self.lan_list], dtype=np.int64)
        cart_x = np.array([p[0] for p in self.cart_list], dtype=np.int64)
        cart_y = np.array([p[1] for p in self.cart_list], dtype=np.int64)
        lan_cell = (lan_y + R) * W + (lan_x + R)
        cart_cell = (cart_y + R) * W + (cart_x + R)
        # Rewriting every lantern/cart cell equals the original "write only some,
        # last write wins" loops only if no two of them share a cell.
        assert len(np.unique(lan_cell)) == len(lan_cell) and len(np.unique(cart_cell)) == len(cart_cell)
        # in-view flat indices: (3, n) light-own, light-other and unlit channels of every lantern cell
        self.lan_idx = (np.array([C_LOWN, C_LOTHER, C_LUNLIT]) * WW)[:, None] + lan_cell[None, :]
        self.lit_cell = C_LIT * WW + lan_cell
        self.lit_square = C_LIT * WW + _square_cells(lan_x, lan_y, _LIT_RADIUS, s, W)
        self.lit_all = np.unique(self.lit_square)  # every cell the lit channel can ever touch
        self.cart_idx = C_CART * WW + cart_cell
        self.lan_vals = np.zeros((3, len(lan_cell)))  # scratch for one view's lantern channels

        # what refresh() read this tick (shared by all views)
        self.tick = -1
        self.lan_sig: Optional[List[Tuple[int, int, int, int]]] = None  # (x, y, light, owner) per lantern
        self.lan_version = 0  # bumped whenever lan_sig changes
        self.light = np.zeros(0, dtype=np.int64)
        self.owner = np.zeros(0, dtype=np.int64)
        self.lan_light = np.zeros(0)  # light / max_light for owned lit lanterns, else 0
        self.unlit = np.zeros(0)
        self.lit_on: np.ndarray = self.lit_cell[:0]  # lit-channel cells to set for the current lanterns
        self.n_owned = 0  # lanterns with light > 0 and an owner
        self.own_lit: Dict[int, int] = {}  # team -> its lit lanterns (lazy, per lantern version)
        self.lan_far: Dict[int, Points] = {}  # view -> lanterns of interest (lazy, per lantern state)
        self.cart_sig: Optional[List[Tuple[int, int, int]]] = None  # (x, y, stock) per cart
        self.cart_version = 0
        self.cart_vals = np.zeros(0)
        self.cart_far: Points = []  # carts with stock
        self.sparse: Dict[int, float] = {}  # in-view cell -> value, the same in every view
        self.lighter_cells: List[Dict[int, float]] = [{} for _ in range(n_views)]  # per view: ally/rival counts
        self.ally_raw: Dict[Tuple[int, int, int], int] = {}  # (view, py, px) -> lighters of that view's team
        self.shade_raw: Dict[Tuple[int, int], int] = {}  # (py, px) -> Shades
        self.shade_xy: Points = []

        # what each view's planes currently show
        self.view_tick = [-1] * n_views
        self.view_dirty: List[List[int]] = [[] for _ in range(n_views)]  # sparse cells it last wrote
        self.view_lan = [-1] * n_views  # lan_version it shows
        self.view_cart = [-1] * n_views  # cart_version it shows

    # ---- reading the sim ------------------------------------------------------
    def refresh(self, sim: Sim) -> None:
        """Read sim's current state (no-op if already done this tick). Touches no plane."""
        if self.tick == sim.tick:
            return
        W, WW, s = self.W, self.WW, sim.size
        # Positions ride along in the signatures, so a moved lantern or cart changes the signature and
        # is caught by the check on the (rare) changed path instead of silently using stale cells.
        lan_sig = [(l.x, l.y, l.light, l.owner) for l in sim.lanterns]
        if lan_sig != self.lan_sig:
            self._read_lanterns(lan_sig)
        cart_sig = [(c.x, c.y, c.stock) for c in sim.carts]
        if cart_sig != self.cart_sig:
            if [(x, y) for x, y, _ in cart_sig] != self.cart_list:
                raise RuntimeError("v2 observe(): carts moved or were added/removed after the first observe()")
            stock = np.array([k for _, _, k in cart_sig], dtype=np.int64)
            self.cart_vals = stock / _CART_MAX
            self.cart_far = [p for p, (_, _, k) in zip(self.cart_list, cart_sig) if k > 0]
            self.cart_sig = cart_sig
            self.cart_version += 1

        # lighters: in its own team's view a lighter is an ally, in every other view a rival
        ally_raw: Dict[Tuple[int, int, int], int] = {}
        rival_raw: Dict[Tuple[int, int, int], int] = {}
        for lt in sim.lighters:
            py, px = lt.y + R, lt.x + R
            mine = self.view_of_team.get(lt.team)
            if mine is None:
                raise RuntimeError(f"v2 observe(): lighter team {lt.team} did not exist at the first observe()")
            for v in range(self.npc_view + 1):
                raw = ally_raw if v == mine else rival_raw
                raw[(v, py, px)] = raw.get((v, py, px), 0) + 1
        cells: List[Dict[int, float]] = [{} for _ in self.view_tick]
        for ch, raw in ((C_ALLY, ally_raw), (C_RIVAL, rival_raw)):
            for (v, py, px), n in raw.items():
                cells[v][ch * WW + py * W + px] = _count_value(n)
        self.lighter_cells, self.ally_raw = cells, ally_raw

        sparse: Dict[int, float] = {}
        shade_raw: Dict[Tuple[int, int], int] = {}
        for sh in sim.shades:
            key = (sh.y + R, sh.x + R)
            shade_raw[key] = shade_raw.get(key, 0) + 1
        for (py, px), n in shade_raw.items():
            sparse[C_SHADE * WW + py * W + px] = _count_value(n)
        self.shade_raw = shade_raw
        self.shade_xy = [(sh.x, sh.y) for sh in sim.shades]
        points = [(C_LURE, it) for it in sim.lures] + [(C_PING, it) for it in sim.pings]
        if sim.thief is not None:
            points.append((C_THIEF, sim.thief))
        if sim.merchant is not None:
            points.append((C_MERCHANT, sim.merchant))
        for ch, it in points:
            sparse[ch * WW + (it.y + R) * W + it.x + R] = 1.0
        for sm in sim.smokes:
            for y in range(max(0, sm.y - 1), min(s, sm.y + 2)):
                for x in range(max(0, sm.x - 1), min(s, sm.x + 2)):
                    sparse[C_SMOKE * WW + (y + R) * W + x + R] = 1.0
        self.sparse = sparse
        self.tick = sim.tick

    def _read_lanterns(self, lan_sig: List[Tuple[int, int, int, int]]) -> None:
        if [(x, y) for x, y, _, _ in lan_sig] != self.lan_list:
            raise RuntimeError("v2 observe(): lanterns moved or were added/removed after the first observe()")
        lo = np.array(lan_sig, dtype=np.int64).reshape(-1, 4)
        self.light, self.owner = light, owner = lo[:, 2], lo[:, 3]
        owned = (light > 0) & (owner >= 0)
        self.lan_light = np.where(owned, light / _MAX_LIGHT, 0.0)  # the original lantern-light plane
        self.unlit = np.where(light == 0, 1.0, 0.0)
        self.n_owned = int(np.count_nonzero(owned))
        # lit: a bright lantern lights its clipped square, a dim lit one only its own cell
        self.lit_on = np.concatenate([self.lit_square[light > _DIM_LIGHT].reshape(-1), self.lit_cell[light > 0]])
        self.own_lit, self.lan_far = {}, {}
        self.lan_sig = lan_sig
        self.lan_version += 1

    # ---- per-view planes ------------------------------------------------------
    def sync(self, view: int) -> None:
        """Bring one view's planes up to the state refresh() read."""
        if self.view_tick[view] == self.tick:
            return
        flat = self.buf[view].reshape(-1)  # a view of buf: writes land there
        if self.view_lan[view] != self.lan_version:
            v = self.lan_vals
            if view == self.npc_view:
                v[0] = 0.0
                np.copyto(v[1], self.lan_light)
            else:
                # light * 1.0, light * 0.0 and light - (light or 0) are exact: the same as np.where
                np.multiply(self.lan_light, self.owner == self.teams[view], out=v[0])
                np.subtract(self.lan_light, v[0], out=v[1])  # lan_light is 0 unless owned
            np.copyto(v[2], self.unlit)
            flat[self.lan_idx] = v
            flat[self.lit_all] = 0.0
            flat[self.lit_on] = 1.0
            self.view_lan[view] = self.lan_version
        if self.view_cart[view] != self.cart_version:
            flat[self.cart_idx] = self.cart_vals
            self.view_cart[view] = self.cart_version
        # sparse channels are zero outside the cells this view last wrote: clear those and write the
        # new ones in one fancy assignment (the dict keeps each cell once, with its final value)
        writes = dict.fromkeys(self.view_dirty[view], 0.0)
        writes.update(self.sparse)
        writes.update(self.lighter_cells[view])
        if writes:
            flat[list(writes)] = list(writes.values())
        self.view_dirty[view] = list(self.sparse) + list(self.lighter_cells[view])
        self.view_tick[view] = self.tick

    # ---- scalars and far vectors ------------------------------------------------
    def team_lit(self, team: int) -> int:
        """Lit lanterns owned by team (sim.team_lit), cached per lantern state."""
        got = self.own_lit.get(team)
        if got is None:
            got = self.own_lit[team] = int(np.count_nonzero((self.light > 0) & (self.owner == team)))
        return got

    def lanterns_of_interest(self, view: int) -> Points:
        """Far-vector lantern candidates of a view, cached per lantern state."""
        got = self.lan_far.get(view)
        if got is None:
            if view == self.npc_view:
                got = [p for p, (_, _, light, _) in zip(self.lan_list, self.lan_sig) if light > 0]
            else:
                # a lighter wants is_target(l, team) or is_rival(l, team). Rival implies owner != team,
                # and target is "not rival and (owner != team or light < max)", so the union is:
                team = self.teams[view]
                got = [
                    p
                    for p, (_, _, light, owner) in zip(self.lan_list, self.lan_sig)
                    if owner != team or light < _TARGET_MAX_LIGHT
                ]
            self.lan_far[view] = got
        return got


def _planes(sim: Sim) -> _Planes:
    pl: Optional[_Planes] = getattr(sim, "_obs_planes", None)
    if pl is None:
        pl = _Planes(sim)
        sim._obs_planes = pl
    pl.refresh(sim)
    return pl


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
    pl = _planes(sim)
    view = pl.view_of_team[team] if role == "lighter" else pl.npc_view
    pl.sync(view)
    x, y = me.x, me.y

    # Every value stored below is a float64 (plane values were rounded once when stored, the rest
    # are Python floats) rounded once to float32: what the original's final astype(float32) did.
    out = np.empty(OBS_DIM, dtype=np.float32)
    patch = out[:_PATCH_LEN].reshape(N_CH, P, P)
    np.copyto(patch, pl.buf[view, :, y : y + P, x : x + P])  # padded coords: cell (x, y) sits at (x+R, y+R)
    # nobody counts themselves
    if role == "lighter":
        patch[C_ALLY, R, R] = _count_value(pl.ally_raw[(view, y + R, x + R)] - 1)
    elif role == "shade":
        patch[C_SHADE, R, R] = _count_value(pl.shade_raw[(y + R, x + R)] - 1)
    elif role == "thief":
        patch[C_THIEF, R, R] = 0.0
    elif role == "merchant":
        patch[C_MERCHANT, R, R] = 0.0
    if sim.smokes and patch[C_SMOKE, R, R] == 0.0:  # outside smoke you cannot see into it
        hidden = patch[C_SMOKE] > 0.0
        if hidden.any():
            patch[C_RIVAL : C_THIEF + 1, hidden] = 0.0

    # scalars
    n_l = max(1, len(sim.lanterns))
    sc = [0.0] * N_SCALARS
    if role == "lighter":
        sc[0] = me.carry / SPEC["max_carry"]
        sc[1] = 1.0 if me.stun > 0 else 0.0
    elif role == "thief":
        sc[0] = me.carry / SPEC["thief"]["max_carry"]
        sc[1] = 1.0 if me.stun > 0 else 0.0
    elif role == "shade":
        sc[1] = 1.0 if me.sated > 0 else 0.0
    sc[2] = sim.tick / _TICKS
    if role == "lighter":
        own = pl.team_lit(team)
        sc[3] = own / n_l
        sc[4] = (pl.n_owned - own) / n_l
        if me.tool > 0:
            sc[4 + me.tool] = 1.0
        sc[9] = me.charges / 5.0
    else:
        sc[4] = pl.n_owned / n_l
    sc[10] = sim.height[y][x] / 2.0
    sc[11 + ROLES.index(role)] = 1.0
    if sim.merchant is not None:
        sc[14 + sim.merchant.offer] = 1.0
        sc[19] = sim.merchant.price / 2.0

    # far vectors: nearest cart with stock, lantern of interest and other Shade
    s = sim.size
    shades = pl.shade_xy
    if role == "shade":
        shades = shades[:idx] + shades[idx + 1 :]  # not yourself
    if role == "shade":
        # Shades (amendment 2026-12-14, SIM_SPEC_V2 "Far vectors"): prey and food instead of carts and lit
        # lanterns. Prey is a carrying, unstunned lighter within the scripted team's sense_radius
        # (squared Euclidean); food is a drainable lantern (0 < light <= dim_light).
        r2 = _SENSE_R2
        prey = [(lt.x, lt.y) for lt in sim.lighters
                if lt.carry > 0 and lt.stun == 0 and (lt.x - x) * (lt.x - x) + (lt.y - y) * (lt.y - y) <= r2]
        food = [(l.x, l.y) for l in sim.lanterns if 0 < l.light <= _DIM_LIGHT]
        far = _nearest(prey, x, y, s) + _nearest(food, x, y, s) + _nearest(shades, x, y, s)
    else:
        far = (
            _nearest(pl.cart_far, x, y, s)
            + _nearest(pl.lanterns_of_interest(view), x, y, s)
            + _nearest(shades, x, y, s)
        )

    out[_PATCH_LEN:] = sc + list(far)
    return out
