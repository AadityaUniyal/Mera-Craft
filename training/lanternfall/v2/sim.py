"""Lanternfall simulation v2: Python reference implementation of docs/SIM_SPEC_V2.md.

v2 adds districts, two height levels, and four agent roles (lighters, Shades,
the thief, the merchant). Every unit takes an action each tick, so any of them
can be driven by a scripted brain, a trained policy, or a human.

The TypeScript twin in apps/web/lib/sim2/ must match this file rule for rule.
Integer and deterministic throughout; floats appear only in rewards and observations.
"""

from __future__ import annotations

import json
from collections import deque
from dataclasses import dataclass, field
from pathlib import Path
from typing import Dict, List, Optional, Sequence, Tuple

from ..sim import INF, NEIGHBOURS, Rng, fnv1a

SPEC_PATH = Path(__file__).resolve().parents[3] / "apps" / "web" / "lib" / "sim2" / "env_spec.json"
SPEC = json.loads(SPEC_PATH.read_text(encoding="utf-8"))

D: int = SPEC["district_size"]
_C = SPEC["cells"]
FLOOR, BLOCK, WATER, BRIDGE, VOID, RAMP, LADDER = (
    _C[k] for k in ("FLOOR", "BLOCK", "WATER", "BRIDGE", "VOID", "RAMP", "LADDER")
)
STREET: int = SPEC["levels"]["street"]
ROOF: int = SPEC["levels"]["roof"]
WALKABLE = frozenset((FLOOR, BRIDGE, RAMP, LADDER))
TYPES: List[str] = SPEC["district_types"]

ACT_STAY, ACT_N, ACT_S, ACT_E, ACT_W, ACT_INTERACT, ACT_TOOL, ACT_PING = range(8)
TOOL_NONE, TOOL_HOOK, TOOL_BELL, TOOL_SMOKE, TOOL_OIL = range(5)
N_LIGHTER_ACTIONS = len(SPEC["lighter_actions"])
N_SHADE_ACTIONS = len(SPEC["shade_actions"])
N_THIEF_ACTIONS = len(SPEC["thief_actions"])
N_MERCHANT_ACTIONS = len(SPEC["merchant_actions"])
MAX_LIGHTERS = len(SPEC["mapgen"]["lighter_spawns"])


# ---- entities ---------------------------------------------------------------
@dataclass
class Lantern:
    x: int
    y: int
    owner: int = -1
    light: int = 0
    oil: int = 0


@dataclass
class Cart:
    x: int
    y: int
    stock: int


@dataclass
class Lighter:
    x: int
    y: int
    team: int
    carry: int = 0
    stun: int = 0
    score: int = 0
    tool: int = 0
    charges: int = 0


@dataclass
class Shade:
    x: int
    y: int
    sated: int = 0


@dataclass
class Thief:
    x: int
    y: int
    carry: int = 0
    stun: int = 0
    score: int = 0


@dataclass
class Merchant:
    x: int
    y: int
    hx: int
    hy: int
    offer: int = 0
    price: int = 0
    sales: int = 0


@dataclass
class Timed:
    """A lure (bell), a smoke cloud, or a ping. owner is -1 except for pings."""

    x: int
    y: int
    ttl: int
    owner: int = -1


@dataclass
class World:
    size: int
    districts: int
    types: List[str]
    grid: List[List[int]]
    height: List[List[int]]
    lanterns: List[Lantern]
    carts: List[Cart]
    lighter_spawns: List[Tuple[int, int]]
    shade_spawns: List[Tuple[int, int]]
    thief_spawn: Tuple[int, int]
    merchant_spawn: Tuple[int, int]


@dataclass
class StepResult:
    rewards: Dict[str, object]
    done: bool
    events: List[dict] = field(default_factory=list)


# ---- movement rules ----------------------------------------------------------
def can_step(grid, height, ax: int, ay: int, bx: int, by: int, shade: bool) -> bool:
    """Static rule for moving from (ax, ay) to the in-bounds neighbour (bx, by).

    Level changes need a connector on either end: ramps for everyone, ladders for
    lighters, the thief and the merchant only. Shades also refuse lit cells, but
    that is dynamic and checked by the caller.
    """
    c = grid[by][bx]
    if c not in WALKABLE or (shade and c == LADDER):
        return False
    if height[ay][ax] == height[by][bx]:
        return True
    a = grid[ay][ax]
    if shade:
        return a == RAMP or c == RAMP
    return a in (RAMP, LADDER) or c in (RAMP, LADDER)


def move_masks(grid, height, size: int, shade: bool) -> List[List[Tuple[bool, bool, bool, bool]]]:
    out = []
    for y in range(size):
        row = []
        for x in range(size):
            m = []
            for dx, dy in NEIGHBOURS:
                nx, ny = x + dx, y + dy
                m.append(
                    0 <= nx < size
                    and 0 <= ny < size
                    and grid[y][x] in WALKABLE
                    and can_step(grid, height, x, y, nx, ny, shade)
                )
            row.append(tuple(m))
        out.append(row)
    return out


def bfs_multi(size: int, starts: Sequence[Tuple[int, int]], mask, blocked=None, max_depth: int = INF) -> List[List[int]]:
    """Multi-source BFS. Starts get distance 0 in the order given. A cell is expanded
    into from u in direction d only if mask[u][d] is true and (blocked is None or not blocked[v]).
    Cells farther than max_depth are left at INF."""
    dist = [[INF] * size for _ in range(size)]
    q = deque()
    for sx, sy in starts:
        if dist[sy][sx] == INF:
            dist[sy][sx] = 0
            q.append((sx, sy))
    while q:
        x, y = q.popleft()
        nd = dist[y][x] + 1
        if nd > max_depth:
            continue
        m = mask[y][x]
        for d, (dx, dy) in enumerate(NEIGHBOURS):
            if not m[d]:
                continue
            nx, ny = x + dx, y + dy
            if dist[ny][nx] != INF or (blocked is not None and blocked[ny][nx]):
                continue
            dist[ny][nx] = nd
            q.append((nx, ny))
    return dist


# ---- world generation --------------------------------------------------------
def choose_types(rng: Rng, n: int) -> List[str]:
    if n == 1:
        return [TYPES[rng.int(len(TYPES))]]
    pool = [t for t in TYPES if t != "hub"]
    for i in range(len(pool) - 1, 0, -1):  # Fisher–Yates
        j = rng.int(i + 1)
        pool[i], pool[j] = pool[j], pool[i]
    if n == 2:
        return pool[:4]
    return pool[:4] + ["hub"] + pool[4:8]


def generate_world(seed: int, districts: int = 1, layout: Optional[Sequence[str]] = None) -> World:
    assert districts in (1, 2, 3), "districts must be 1, 2 or 3"
    mg = SPEC["mapgen"]
    rng = Rng(seed)
    n = districts
    size = D * n
    types = list(layout) if layout is not None else choose_types(rng, n)
    assert len(types) == n * n and all(t in TYPES for t in types)

    grid = [[FLOOR] * size for _ in range(size)]
    height = [[STREET] * size for _ in range(size)]
    for i in range(size):
        for x, y in ((i, 0), (i, size - 1), (0, i), (size - 1, i)):
            grid[y][x] = VOID
            height[y][x] = 0

    sd = types.index("hub") if "hub" in types else 0
    sox, soy = (sd % n) * D, (sd // n) * D
    lighter_spawns = [(sox + x, soy + y) for x, y in mg["lighter_spawns"]]
    shade_spawns = []
    for sx, sy in mg["shade_spawns"]:  # slot-major, so early Shades spread across districts
        for k in range(n * n):
            shade_spawns.append(((k % n) * D + sx, (k // n) * D + sy))
    reserved = lighter_spawns + shade_spawns
    clear = mg["spawn_clearance"]

    def near_spawn(x: int, y: int) -> bool:
        return any(max(abs(x - px), abs(y - py)) <= clear for px, py in reserved)

    lanterns: List[Lantern] = []
    carts: List[Cart] = []
    lantern_cells = set()
    cart_cells = set()

    for k in range(n * n):
        p = SPEC["district_params"][types[k]]
        ox, oy = (k % n) * D, (k // n) * D

        def setc(lx: int, ly: int, c: int) -> None:
            grid[oy + ly][ox + lx] = c
            if c == WATER:
                height[oy + ly][ox + lx] = 0

        # 1. canal
        if p["canal"]:
            cy = mg["canal_row_min"] + rng.int(mg["canal_row_span"])
            for lx in range(1, D - 1):
                setc(lx, cy, WATER)
            nb = 1 + rng.int(p["max_bridges"])
            for _ in range(nb):
                bx = 2 + rng.int(D - 4)
                grid[oy + cy][ox + bx] = BRIDGE
                height[oy + cy][ox + bx] = STREET
        # 2. pool (fixed pattern, no random draws)
        if p["pool"]:
            for ly in range(7, 17):
                for lx in range(7, 17):
                    if not (9 <= lx <= 14 and 9 <= ly <= 14):
                        setc(lx, ly, WATER)
            for lx, ly in ((11, 11), (12, 11), (11, 12), (12, 12)):
                setc(lx, ly, BLOCK)
            for lx, ly in ((11, 7), (11, 8), (12, 15), (12, 16), (7, 12), (8, 12), (15, 11), (16, 11)):
                grid[oy + ly][ox + lx] = BRIDGE
                height[oy + ly][ox + lx] = STREET
        # 3. tower
        if p["tower"]:
            for lx, ly in mg["tower"]:
                setc(lx, ly, BLOCK)
        # 4. roofs and their connectors
        placed = 0
        for _ in range(mg["roof_attempts"]):
            if placed >= p["roofs"]:
                break
            w = mg["roof_w_min"] + rng.int(mg["roof_w_span"])
            h = mg["roof_h_min"] + rng.int(mg["roof_h_span"])
            rx = 1 + rng.int(D - w - 1)
            ry = 1 + rng.int(D - h - 1)
            cells = [(ox + rx + i, oy + ry + j) for j in range(h) for i in range(w)]
            if not all(grid[y][x] == FLOOR and height[y][x] == STREET and not near_spawn(x, y) for x, y in cells):
                continue
            for x, y in cells:
                height[y][x] = ROOF
            placed += 1
            cands = []
            border = (
                [(rx + i, ry - 1) for i in range(w)]
                + [(rx + i, ry + h) for i in range(w)]
                + [(rx - 1, ry + j) for j in range(h)]
                + [(rx + w, ry + j) for j in range(h)]
            )
            for lx, ly in border:
                if 1 <= lx <= D - 2 and 1 <= ly <= D - 2:
                    gx, gy = ox + lx, oy + ly
                    if grid[gy][gx] == FLOOR and height[gy][gx] == STREET and not near_spawn(gx, gy):
                        cands.append((gx, gy))
            for kind, count in ((RAMP, mg["roof_connectors"]["ramps"]), (LADDER, mg["roof_connectors"]["ladders"])):
                for _ in range(count):
                    if cands:
                        gx, gy = cands.pop(rng.int(len(cands)))
                        grid[gy][gx] = kind
        # 5. stalls (two BLOCK cells, lantern on the cell south of the first)
        here = 0
        for _ in range(p["stall_attempts"]):
            x = ox + 1 + rng.int(D - 3)
            y = oy + 1 + rng.int(D - 2)
            if here >= p["max_lanterns"]:
                continue
            trio = ((x, y), (x + 1, y), (x, y + 1))
            if y + 1 >= size:
                continue
            if not all(grid[cy_][cx_] == FLOOR for cx_, cy_ in trio):
                continue
            if len({height[cy_][cx_] for cx_, cy_ in trio}) != 1:
                continue
            if any(c in lantern_cells or near_spawn(*c) for c in trio):
                continue
            grid[y][x] = BLOCK
            grid[y][x + 1] = BLOCK
            lanterns.append(Lantern(x, y + 1))
            lantern_cells.add((x, y + 1))
            here += 1
        # 6. carts (street level only)
        placed = 0
        for _ in range(mg["cart_attempts"]):
            if placed >= p["carts"]:
                break
            x = ox + 1 + rng.int(D - 2)
            y = oy + 1 + rng.int(D - 2)
            if grid[y][x] != FLOOR or height[y][x] != STREET:
                continue
            if (x, y) in lantern_cells or (x, y) in cart_cells or near_spawn(x, y):
                continue
            carts.append(Cart(x, y, SPEC["cart"]["max_stock"]))
            cart_cells.add((x, y))
            placed += 1

    def resolve(district: int, pref: Sequence[int]) -> Tuple[int, int]:
        """First street FLOOR cell (no lantern or cart) by BFS over all cells from the preferred cell."""
        ox, oy = (district % n) * D, (district // n) * D
        start = (ox + pref[0], oy + pref[1])
        seen = {start}
        q = deque([start])
        while q:
            x, y = q.popleft()
            if grid[y][x] == FLOOR and height[y][x] == STREET and (x, y) not in lantern_cells and (x, y) not in cart_cells:
                return (x, y)
            for dx, dy in NEIGHBOURS:
                nx, ny = x + dx, y + dy
                if 0 <= nx < size and 0 <= ny < size and (nx, ny) not in seen:
                    seen.add((nx, ny))
                    q.append((nx, ny))
        raise RuntimeError("no free cell")

    thief_d = types.index("alley") if "alley" in types else n * n - 1
    merchant_d = types.index("wharf") if "wharf" in types else sd
    thief_spawn = resolve(thief_d, mg["thief_spawn"])
    merchant_spawn = resolve(merchant_d, mg["merchant_spawn"])

    # 7. reachability for lighters, from the first lighter spawn
    reach = bfs_multi(size, [lighter_spawns[0]], move_masks(grid, height, size, shade=False))
    lanterns = [l for l in lanterns if reach[l.y][l.x] < INF]
    carts = [c for c in carts if reach[c.y][c.x] < INF]
    return World(size, n, types, grid, height, lanterns, carts, lighter_spawns, shade_spawns, thief_spawn, merchant_spawn)


def world_hash(w: World) -> int:
    vals = [w.size]
    for row in w.grid:
        vals += row
    for row in w.height:
        vals += row
    for l in w.lanterns:
        vals += [l.x, l.y]
    for c in w.carts:
        vals += [c.x, c.y]
    vals += [w.thief_spawn[0], w.thief_spawn[1], w.merchant_spawn[0], w.merchant_spawn[1]]
    return fnv1a(vals)


def manhattan(a, b) -> int:
    return abs(a.x - b.x) + abs(a.y - b.y)


# ---- the simulation ----------------------------------------------------------
class Sim:
    def __init__(
        self,
        seed: int,
        districts: int = 1,
        teams: Sequence[int] = (0, 1),
        thief: bool = True,
        merchant: bool = True,
        layout: Optional[Sequence[str]] = None,
    ) -> None:
        assert 1 <= len(teams) <= MAX_LIGHTERS
        self.seed = seed
        self.world = w = generate_world(seed, districts, layout)
        self.size = w.size
        self.districts = districts
        self.grid = w.grid
        self.height = w.height
        self.lanterns = w.lanterns
        self.carts = w.carts
        self.lmask = move_masks(w.grid, w.height, w.size, shade=False)
        self.smask = move_masks(w.grid, w.height, w.size, shade=True)
        self.lighters = [Lighter(x, y, t) for (x, y), t in zip(w.lighter_spawns, teams)]
        self.shades: List[Shade] = []
        self.thief: Optional[Thief] = Thief(*w.thief_spawn) if thief else None
        self.merchant: Optional[Merchant] = (
            Merchant(w.merchant_spawn[0], w.merchant_spawn[1], w.merchant_spawn[0], w.merchant_spawn[1]) if merchant else None
        )
        self.lures: List[Timed] = []
        self.smokes: List[Timed] = []
        self.pings: List[Timed] = []
        self.rng = Rng(seed * 7919 + 1)  # gameplay RNG, separate from map generation
        if self.merchant is not None:
            self._new_offer()
        self.tick = 0
        self.done = False

    # ---- helpers -------------------------------------------------------
    def lantern_at(self, x: int, y: int) -> Optional[Lantern]:
        for l in self.lanterns:
            if l.x == x and l.y == y:
                return l
        return None

    def cart_at(self, x: int, y: int) -> Optional[Cart]:
        for c in self.carts:
            if c.x == x and c.y == y:
                return c
        return None

    def lit_grid(self) -> List[List[bool]]:
        """A lantern with light above dim_light lights radius lit_radius; a dim lantern lights only its own cell."""
        ls = SPEC["lantern"]
        size = self.size
        lit = [[False] * size for _ in range(size)]
        for l in self.lanterns:
            if l.light <= 0:
                continue
            r = ls["lit_radius"] if l.light > ls["dim_light"] else 0
            for y in range(max(0, l.y - r), min(size, l.y + r + 1)):
                for x in range(max(0, l.x - r), min(size, l.x + r + 1)):
                    lit[y][x] = True
        return lit

    def lit_now(self) -> List[List[bool]]:
        """lit_grid() for the current tick, cached. Valid between steps (brains use this)."""
        c = getattr(self, "_lit_cache", None)
        if c is None or c[0] != self.tick:
            c = (self.tick, self.lit_grid())
            self._lit_cache = c
        return c[1]

    def smoked(self, x: int, y: int) -> bool:
        return any(max(abs(s.x - x), abs(s.y - y)) <= 1 for s in self.smokes)

    def team_lit(self, team: int) -> int:
        return sum(1 for l in self.lanterns if l.light > 0 and l.owner == team)

    def teams(self) -> List[int]:
        return sorted({lt.team for lt in self.lighters})

    def alone(self, i: int) -> bool:
        me = self.lighters[i]
        r = SPEC["thief"]["alone_radius"]
        return not any(j != i and manhattan(o, me) <= r for j, o in enumerate(self.lighters))

    def _new_offer(self) -> None:
        m = self.merchant
        m.offer = 1 + self.rng.int(4)
        m.price = SPEC["tools"]["price"][m.offer]

    def _feed(self, i: int, lantern: Lantern, events: List[dict]) -> None:
        ls = SPEC["lantern"]
        lt = self.lighters[i]
        lt.carry -= 1
        if lantern.owner >= 0 and lantern.owner != lt.team and lantern.light > 0:
            lantern.light = max(0, lantern.light - ls["light_per_ember"])
            if lantern.light == 0:
                lantern.owner = -1
            lt.score += SPEC["scoring"]["douse"]
            events.append({"type": "douse", "lighter": i})
        else:
            lantern.owner = lt.team
            lantern.light = min(ls["max_light"], lantern.light + ls["light_per_ember"])
            lt.score += SPEC["scoring"]["deposit"]
            events.append({"type": "deposit", "lighter": i})

    def nearest_lantern(self, x: int, y: int, reach: int) -> Optional[Lantern]:
        best, best_d = None, reach + 1
        for l in self.lanterns:
            d = abs(l.x - x) + abs(l.y - y)
            if d < best_d:
                best, best_d = l, d
        return best

    # ---- step ----------------------------------------------------------
    def step(
        self,
        lighter_actions: Sequence[int],
        shade_actions: Optional[Sequence[int]] = None,
        thief_action: int = 0,
        merchant_action: int = 0,
    ) -> StepResult:
        assert not self.done, "night is over; create a new Sim"
        ls, cart_spec, tools = SPEC["lantern"], SPEC["cart"], SPEC["tools"]
        t = self.tick
        ev: List[dict] = []
        max_carry = SPEC["max_carry"]

        # 1. lighters, in index order
        for i, lt in enumerate(self.lighters):
            if lt.stun > 0:
                lt.stun -= 1
                continue
            a = lighter_actions[i]
            if ACT_N <= a <= ACT_W:
                if self.lmask[lt.y][lt.x][a - 1]:
                    dx, dy = NEIGHBOURS[a - 1]
                    lt.x += dx
                    lt.y += dy
            elif a == ACT_INTERACT:
                cart = self.cart_at(lt.x, lt.y)
                lantern = self.lantern_at(lt.x, lt.y)
                th, m = self.thief, self.merchant
                if cart is not None and cart.stock > 0 and lt.carry < max_carry:
                    lt.carry += 1
                    cart.stock -= 1
                    ev.append({"type": "pickup", "lighter": i})
                elif lantern is not None and lt.carry > 0:
                    self._feed(i, lantern, ev)
                elif th is not None and th.stun == 0 and manhattan(th, lt) <= 1:
                    give = min(th.carry, max_carry - lt.carry)
                    lt.carry += give
                    th.carry = 0
                    th.stun = SPEC["thief"]["stun_ticks"]
                    ev.append({"type": "scare", "lighter": i, "recovered": give})
                elif m is not None and manhattan(m, lt) <= 1 and lt.tool == TOOL_NONE and lt.carry >= m.price:
                    lt.carry -= m.price
                    lt.tool = m.offer
                    lt.charges = tools["charges"][m.offer]
                    m.sales += m.price
                    ev.append({"type": "buy", "lighter": i, "tool": m.offer, "price": m.price})
            elif a == ACT_TOOL and lt.tool != TOOL_NONE:
                used = False
                if lt.tool == TOOL_HOOK:
                    target = self.nearest_lantern(lt.x, lt.y, tools["hook_reach"])
                    if target is not None and lt.carry > 0:
                        self._feed(i, target, ev)
                        used = True
                elif lt.tool == TOOL_BELL:
                    self.lures.append(Timed(lt.x, lt.y, tools["bell_ticks"]))
                    used = True
                elif lt.tool == TOOL_SMOKE:
                    self.smokes.append(Timed(lt.x, lt.y, tools["smoke_ticks"]))
                    used = True
                elif lt.tool == TOOL_OIL:
                    target = self.nearest_lantern(lt.x, lt.y, 1)
                    if target is not None:
                        target.oil = tools["oil_ticks"]
                        used = True
                if used:
                    ev.append({"type": "tool", "lighter": i, "tool": lt.tool})
                    lt.charges -= 1
                    if lt.charges == 0:
                        lt.tool = TOOL_NONE
            elif a == ACT_PING:
                self.pings = [p for p in self.pings if p.owner != i]
                self.pings.append(Timed(lt.x, lt.y, tools["ping_ticks"], i))
                ev.append({"type": "ping", "lighter": i})

        # 2. thief
        th = self.thief
        if th is not None:
            tspec = SPEC["thief"]
            a = thief_action
            if th.stun > 0:
                th.stun -= 1
            elif ACT_N <= a <= ACT_W:
                if t % tspec["move_every"] == 0 and self.lmask[th.y][th.x][a - 1]:
                    dx, dy = NEIGHBOURS[a - 1]
                    th.x += dx
                    th.y += dy
            elif a == ACT_INTERACT:
                cart = self.cart_at(th.x, th.y)
                m = self.merchant
                if cart is not None and cart.stock > 0 and th.carry < tspec["max_carry"]:
                    cart.stock -= 1
                    th.carry += 1
                    ev.append({"type": "cart_stolen"})
                elif m is not None and th.carry > 0 and manhattan(m, th) <= 1:
                    th.score += th.carry
                    m.sales += th.carry
                    ev.append({"type": "sell", "n": th.carry})
                    th.carry = 0
                elif th.carry < tspec["max_carry"]:
                    for i, lt in enumerate(self.lighters):
                        if manhattan(lt, th) <= 1 and lt.carry > 0 and lt.stun == 0 and self.alone(i):
                            lt.carry -= 1
                            th.carry += 1
                            ev.append({"type": "stolen", "lighter": i})
                            break

        # 3. merchant (moves only every move_every ticks, and stays near home)
        m = self.merchant
        if m is not None and t % SPEC["merchant"]["move_every"] == 0 and ACT_N <= merchant_action <= ACT_W:
            if self.lmask[m.y][m.x][merchant_action - 1]:
                dx, dy = NEIGHBOURS[merchant_action - 1]
                nx, ny = m.x + dx, m.y + dy
                if max(abs(nx - m.hx), abs(ny - m.hy)) <= SPEC["merchant"]["home_radius"]:
                    m.x, m.y = nx, ny

        # 4. shades: move on move ticks, then drain a dim lantern next to them
        sh = SPEC["shade"]
        lit = self.lit_grid()  # computed once for the whole shade phase
        sacts = shade_actions or ()
        for k, s in enumerate(self.shades):
            if s.sated > 0:
                s.sated -= 1
                continue
            if t % sh["move_every"] != 0:
                continue
            a = sacts[k] if k < len(sacts) else ACT_STAY
            if ACT_N <= a <= ACT_W and self.smask[s.y][s.x][a - 1]:
                dx, dy = NEIGHBOURS[a - 1]
                if not lit[s.y + dy][s.x + dx]:
                    s.x += dx
                    s.y += dy
            for li, l in enumerate(self.lanterns):
                if 0 < l.light <= ls["dim_light"] and abs(l.x - s.x) + abs(l.y - s.y) <= 1:
                    l.light -= 1
                    if l.light == 0:
                        l.owner = -1
                    s.sated = sh["sated_ticks"]
                    ev.append({"type": "drain", "shade": k, "lantern": li})
                    break

        # 5. contacts
        for s in self.shades:
            if s.sated > 0:
                continue
            for i, lt in enumerate(self.lighters):
                if lt.x == s.x and lt.y == s.y and lt.stun == 0:
                    ev.append({"type": "caught", "lighter": i, "lost": lt.carry})
                    lt.carry = 0
                    lt.stun = SPEC["stun_ticks"]
                    s.sated = sh["sated_ticks"]
                    break

        # 6. decay (oiled lanterns skip it), 7. refill
        if (t + 1) % ls["decay_every"] == 0:
            for l in self.lanterns:
                if l.oil > 0 or l.light == 0:
                    continue
                l.light -= 1
                if l.light == 0:
                    l.owner = -1
        if (t + 1) % cart_spec["refill_every"] == 0:
            for c in self.carts:
                c.stock = min(cart_spec["max_stock"], c.stock + 1)

        # 8. timers
        for l in self.lanterns:
            if l.oil > 0:
                l.oil -= 1
        for lst in (self.lures, self.smokes, self.pings):
            for item in lst:
                item.ttl -= 1
        self.lures = [x for x in self.lures if x.ttl > 0]
        self.smokes = [x for x in self.smokes if x.ttl > 0]
        self.pings = [x for x in self.pings if x.ttl > 0]

        # 9. merchant offer rotation
        if m is not None and (t + 1) % SPEC["merchant"]["offer_every"] == 0:
            self._new_offer()

        # 10. spawn (schedule count per district row: count × districts)
        base = 0
        for at_tick, count in sh["schedule"]:
            if at_tick <= t + 1:
                base = count
        target = base * self.districts
        spawns = self.world.shade_spawns
        while len(self.shades) < target:
            px, py = spawns[len(self.shades) % len(spawns)]
            self.shades.append(Shade(px, py))

        # 11. advance
        self.tick = t + 1
        self.done = self.tick >= SPEC["ticks_per_night"]
        return StepResult(self._rewards(ev), self.done, ev)

    def _rewards(self, ev: List[dict]) -> Dict[str, object]:
        rw = SPEC["reward"]
        lr, sr, tr, mr = rw["lighter"], rw["shade"], rw["thief"], rw["merchant"]
        team = {tm: 0.0 for tm in self.teams()}
        shades = thief = merchant = 0.0
        for e in ev:
            ty = e["type"]
            if ty == "pickup":
                team[self.lighters[e["lighter"]].team] += lr["pickup"]
            elif ty == "deposit":
                team[self.lighters[e["lighter"]].team] += lr["deposit"]
            elif ty == "douse":
                team[self.lighters[e["lighter"]].team] += lr["douse"]
            elif ty == "caught":
                team[self.lighters[e["lighter"]].team] += lr["ember_lost"] * e["lost"]
                shades += sr["ember_lost"] * e["lost"]
            elif ty == "stolen":
                team[self.lighters[e["lighter"]].team] += lr["ember_stolen"]
                thief += tr["steal"]
            elif ty == "scare":
                team[self.lighters[e["lighter"]].team] += lr["scare"]
                thief += tr["scared"]
            elif ty == "cart_stolen":
                thief += tr["steal"]
            elif ty == "sell":
                thief += tr["sell"] * e["n"]
                merchant += mr["sale"] * e["n"]
            elif ty == "buy":
                merchant += mr["sale"] * e["price"]
            elif ty == "drain":
                shades += sr["drain"]
        if self.done:
            for tm in team:
                team[tm] += lr["dawn_bonus_per_lantern"] * self.team_lit(tm)
        return {
            "lighters": [team[lt.team] for lt in self.lighters],
            "shades": shades,
            "thief": thief,
            "merchant": merchant,
        }

    # ---- scores and hashing ---------------------------------------------
    def team_score(self, team: int) -> int:
        s = sum(lt.score for lt in self.lighters if lt.team == team)
        if self.done:
            s += SPEC["scoring"]["dawn_bonus_per_lantern"] * self.team_lit(team)
        return s

    def state_hash(self) -> int:
        vals = [self.tick]
        for lt in self.lighters:
            vals += [lt.x, lt.y, lt.carry, lt.stun, lt.score, lt.tool, lt.charges]
        for l in self.lanterns:
            vals += [l.owner + 1, l.light, l.oil]
        for c in self.carts:
            vals.append(c.stock)
        vals.append(len(self.shades))
        for s in self.shades:
            vals += [s.x, s.y, s.sated]
        if self.thief is not None:
            th = self.thief
            vals += [th.x, th.y, th.carry, th.stun, th.score]
        if self.merchant is not None:
            m = self.merchant
            vals += [m.x, m.y, m.offer, m.price, m.sales]
        for lst in (self.lures, self.smokes, self.pings):
            vals.append(len(lst))
            for item in lst:
                vals += [item.x, item.y, item.ttl, item.owner + 1]
        return fnv1a(vals)
