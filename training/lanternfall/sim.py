"""Lanternfall simulation: Python reference implementation of docs/SIM_SPEC.md.

The TypeScript twin in apps/web/lib/sim/ must match this file rule for rule.
Keep both in the same structure so a reviewer can diff them side by side.
"""

from __future__ import annotations

import json
from collections import deque
from dataclasses import dataclass, field
from pathlib import Path
from typing import List, Optional, Tuple

SPEC_PATH = Path(__file__).resolve().parents[2] / "apps" / "web" / "lib" / "sim" / "env_spec.json"
SPEC = json.loads(SPEC_PATH.read_text(encoding="utf-8"))

GRID: int = SPEC["grid"]
FLOOR, BLOCK, WATER, BRIDGE, VOID = (SPEC["cells"][k] for k in ("FLOOR", "BLOCK", "WATER", "BRIDGE", "VOID"))
NEIGHBOURS: Tuple[Tuple[int, int], ...] = ((0, -1), (0, 1), (1, 0), (-1, 0))  # N, S, E, W
ACT_STAY, ACT_N, ACT_S, ACT_E, ACT_W, ACT_INTERACT = range(6)
N_ACTIONS = len(SPEC["actions"])
INF = 1_000_000_000


class Rng:
    """Park–Miller minimal standard generator (integer-exact in Python and JS)."""

    M = 2147483647

    def __init__(self, seed: int) -> None:
        s = seed % self.M
        if s <= 0:
            s += self.M - 1
        self.s = s

    def next(self) -> int:
        self.s = (self.s * 16807) % self.M
        return self.s

    def int(self, n: int) -> int:
        return self.next() % n


def fnv1a(values) -> int:
    h = 2166136261
    for v in values:
        h = ((h ^ (v & 0xFFFFFFFF)) * 16777619) & 0xFFFFFFFF
    return h


@dataclass
class Lantern:
    x: int
    y: int
    owner: int = -1
    light: int = 0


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


@dataclass
class Shade:
    x: int
    y: int
    sated: int = 0


@dataclass
class MapData:
    grid: List[List[int]]
    lanterns: List[Lantern]
    carts: List[Cart]


def walkable(grid: List[List[int]], x: int, y: int) -> bool:
    return 0 <= x < GRID and 0 <= y < GRID and grid[y][x] in (FLOOR, BRIDGE)


def bfs(start: Tuple[int, int], passable) -> List[List[int]]:
    """Distances from start; only cells where passable(x, y) is true are expanded into."""
    dist = [[INF] * GRID for _ in range(GRID)]
    sx, sy = start
    dist[sy][sx] = 0
    q = deque([start])
    while q:
        x, y = q.popleft()
        d = dist[y][x] + 1
        for dx, dy in NEIGHBOURS:
            nx, ny = x + dx, y + dy
            if 0 <= nx < GRID and 0 <= ny < GRID and dist[ny][nx] == INF and passable(nx, ny):
                dist[ny][nx] = d
                q.append((nx, ny))
    return dist


def generate_map(seed: int) -> MapData:
    mg = SPEC["mapgen"]
    rng = Rng(seed)
    grid = [[FLOOR] * GRID for _ in range(GRID)]
    for i in range(GRID):
        grid[0][i] = grid[GRID - 1][i] = grid[i][0] = grid[i][GRID - 1] = VOID

    cy = mg["canal_row_min"] + rng.int(mg["canal_row_span"])
    for x in range(1, GRID - 1):
        grid[cy][x] = WATER
    nb = 1 + rng.int(mg["max_bridges"])
    for _ in range(nb):
        bx = 2 + rng.int(20)
        grid[cy][bx] = BRIDGE

    for tx, ty in mg["tower"]:
        grid[ty][tx] = BLOCK

    spawns = [tuple(mg["spawn_keeper"]), tuple(mg["spawn_agent"])] + [tuple(p) for p in SPEC["shade"]["spawns"]]
    clear = mg["spawn_clearance"]

    def near_spawn(x: int, y: int) -> bool:
        return any(max(abs(x - sx), abs(y - sy)) <= clear for sx, sy in spawns)

    lanterns: List[Lantern] = []
    lantern_cells = set()
    for _ in range(mg["stall_attempts"]):
        x = 1 + rng.int(21)
        y = 1 + rng.int(22)
        cells = [(x, y), (x + 1, y), (x, y + 1)]
        if len(lanterns) >= mg["max_lanterns"]:
            continue
        if not all(0 <= cx < GRID and 0 <= cy2 < GRID for cx, cy2 in cells):
            continue
        if not all(grid[cy2][cx] == FLOOR for cx, cy2 in cells):
            continue
        if any(c in lantern_cells for c in cells) or any(near_spawn(cx, cy2) for cx, cy2 in cells):
            continue
        grid[y][x] = BLOCK
        grid[y][x + 1] = BLOCK
        lanterns.append(Lantern(x, y + 1))
        lantern_cells.add((x, y + 1))

    carts: List[Cart] = []
    cart_cells = set()
    for _ in range(mg["cart_attempts"]):
        if len(carts) >= SPEC["cart"]["count"]:
            break
        x = 1 + rng.int(22)
        y = 1 + rng.int(22)
        if grid[y][x] != FLOOR or (x, y) in lantern_cells or (x, y) in cart_cells or near_spawn(x, y):
            continue
        carts.append(Cart(x, y, SPEC["cart"]["max_stock"]))
        cart_cells.add((x, y))

    reach = bfs(tuple(mg["spawn_keeper"]), lambda x, y: walkable(grid, x, y))
    lanterns = [l for l in lanterns if reach[l.y][l.x] < INF]
    carts = [c for c in carts if reach[c.y][c.x] < INF]
    return MapData(grid, lanterns, carts)


def map_hash(m: MapData) -> int:
    vals = [c for row in m.grid for c in row]
    for l in m.lanterns:
        vals += [l.x, l.y]
    for c in m.carts:
        vals += [c.x, c.y]
    return fnv1a(vals)


@dataclass
class StepResult:
    rewards: List[float]
    done: bool
    events: List[dict] = field(default_factory=list)


class Sim:
    def __init__(self, seed: int, coop: bool = False) -> None:
        self.seed = seed
        self.coop = coop
        m = generate_map(seed)
        self.grid = m.grid
        self.lanterns = m.lanterns
        self.carts = m.carts
        mg = SPEC["mapgen"]
        kx, ky = mg["spawn_keeper"]
        ax, ay = mg["spawn_agent"]
        self.lighters = [Lighter(kx, ky, 0), Lighter(ax, ay, 0 if coop else 1)]
        self.shades: List[Shade] = []
        # Gameplay RNG is separate from the map-generation RNG (SIM_SPEC: Random numbers).
        self.rng = Rng(seed * 7919 + 1)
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
        r = SPEC["lantern"]["lit_radius"]
        lit = [[False] * GRID for _ in range(GRID)]
        for l in self.lanterns:
            if l.light > 0:
                for y in range(max(0, l.y - r), min(GRID, l.y + r + 1)):
                    for x in range(max(0, l.x - r), min(GRID, l.x + r + 1)):
                        lit[y][x] = True
        return lit

    def team_lit(self, team: int) -> int:
        return sum(1 for l in self.lanterns if l.light > 0 and l.owner == team)

    def teams(self) -> List[int]:
        return sorted({lt.team for lt in self.lighters})

    # ---- step ----------------------------------------------------------
    def step(self, actions: List[int]) -> StepResult:
        assert not self.done, "night is over; create a new Sim"
        ls = SPEC["lantern"]
        rw = SPEC["reward"]
        t = self.tick
        event_reward = [0.0] * len(self.lighters)
        events: List[dict] = []

        # 1. lighters
        for i, lt in enumerate(self.lighters):
            if lt.stun > 0:
                lt.stun -= 1
                continue
            a = actions[i]
            if ACT_N <= a <= ACT_W:
                dx, dy = NEIGHBOURS[a - 1]
                if walkable(self.grid, lt.x + dx, lt.y + dy):
                    lt.x += dx
                    lt.y += dy
            elif a == ACT_INTERACT:
                cart = self.cart_at(lt.x, lt.y)
                lantern = self.lantern_at(lt.x, lt.y)
                if cart is not None and cart.stock > 0 and lt.carry < SPEC["max_carry"]:
                    lt.carry += 1
                    cart.stock -= 1
                    event_reward[i] += rw["pickup"]
                    events.append({"type": "pickup", "lighter": i})
                elif lantern is not None and lt.carry > 0:
                    lt.carry -= 1
                    if lantern.owner >= 0 and lantern.owner != lt.team and lantern.light > 0:
                        lantern.light = max(0, lantern.light - ls["light_per_ember"])
                        if lantern.light == 0:
                            lantern.owner = -1
                        lt.score += SPEC["scoring"]["douse"]
                        event_reward[i] += rw["douse"]
                        events.append({"type": "douse", "lighter": i})
                    else:
                        lantern.owner = lt.team
                        lantern.light = min(ls["max_light"], lantern.light + ls["light_per_ember"])
                        lt.score += SPEC["scoring"]["deposit"]
                        event_reward[i] += rw["deposit"]
                        events.append({"type": "deposit", "lighter": i})

        # 2. shades
        sh = SPEC["shade"]
        lit = self.lit_grid()  # lanterns cannot change during the shade phase

        def shade_walkable(x: int, y: int) -> bool:
            return walkable(self.grid, x, y) and not lit[y][x]

        for s in self.shades:
            if s.sated > 0:
                s.sated -= 1
                continue
            if t % sh["move_every"] != 0:
                continue
            reach = bfs((s.x, s.y), shade_walkable)
            target = None
            best = INF
            for lt in self.lighters:
                d = reach[lt.y][lt.x]
                if d < best:
                    best, target = d, lt
            r = self.rng.int(100)
            if r < sh["random_move_pct"]:
                dx, dy = NEIGHBOURS[self.rng.int(4)]
                if shade_walkable(s.x + dx, s.y + dy):
                    s.x += dx
                    s.y += dy
            elif target is not None:
                dist = bfs((target.x, target.y), shade_walkable)
                best_d = dist[s.y][s.x]
                move = None
                for dx, dy in NEIGHBOURS:
                    nx, ny = s.x + dx, s.y + dy
                    if shade_walkable(nx, ny) and dist[ny][nx] < best_d:
                        best_d = dist[ny][nx]
                        move = (nx, ny)
                if move is not None:
                    s.x, s.y = move

        # 3. contacts
        for s in self.shades:
            for i, lt in enumerate(self.lighters):
                if lt.x == s.x and lt.y == s.y and lt.stun == 0:
                    event_reward[i] += rw["ember_lost"] * lt.carry
                    events.append({"type": "caught", "lighter": i, "lost": lt.carry})
                    lt.carry = 0
                    lt.stun = SPEC["stun_ticks"]
                    s.sated = sh["sated_ticks"]
                    break

        # 4. decay, 5. refill
        if (t + 1) % ls["decay_every"] == 0:
            for l in self.lanterns:
                l.light = max(0, l.light - 1)
                if l.light == 0:
                    l.owner = -1
        if (t + 1) % SPEC["cart"]["refill_every"] == 0:
            for c in self.carts:
                c.stock = min(SPEC["cart"]["max_stock"], c.stock + 1)

        # 6. spawn
        target_count = 0
        for at_tick, count in sh["schedule"]:
            if at_tick <= t + 1:
                target_count = count
        while len(self.shades) < target_count:
            px, py = sh["spawns"][len(self.shades) % len(sh["spawns"])]
            self.shades.append(Shade(px, py))

        # 7. advance and team rewards
        self.tick = t + 1
        self.done = self.tick >= SPEC["ticks_per_night"]
        team_reward = {team: 0.0 for team in self.teams()}
        for i, lt in enumerate(self.lighters):
            team_reward[lt.team] += event_reward[i]
        if self.done:
            for team in team_reward:
                team_reward[team] += rw["dawn_bonus_per_lantern"] * self.team_lit(team)
        rewards = [team_reward[lt.team] for lt in self.lighters]
        return StepResult(rewards, self.done, events)

    # ---- scores and hashing ---------------------------------------------
    def team_score(self, team: int) -> int:
        s = sum(lt.score for lt in self.lighters if lt.team == team)
        if self.done:
            s += SPEC["scoring"]["dawn_bonus_per_lantern"] * self.team_lit(team)
        return s

    def state_hash(self) -> int:
        vals = [self.tick]
        for lt in self.lighters:
            vals += [lt.x, lt.y, lt.carry, lt.stun, lt.score]
        for l in self.lanterns:
            vals += [l.owner + 1, l.light]
        for c in self.carts:
            vals.append(c.stock)
        vals.append(len(self.shades))
        for s in self.shades:
            vals += [s.x, s.y, s.sated]
        return fnv1a(vals)
