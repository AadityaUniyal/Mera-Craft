"""Tallow's scenario suite (the "cases", GAME_PLAN.md §7.3 item 4).

A case is a short, seeded situation cut out of a real night: build the night-0
Sim for a map seed (one district, Keeper lighter 0 on team 0, Tallow lighter 1
on team 1), then edit the state deterministically to set the situation up, run
H ticks with Tallow driven by the policy under test and everyone else scripted
(`Cast`, Keeper eps 0), and score the run as a success or a failure.

Placement searches the generated world for suitable cells (walkable, reachable
from the lighter spawn, not on a lantern, cart or another unit) and picks one
with a per-case Park–Miller RNG, so it is deterministic and spread over the map.
If a map seed cannot host the situation, `build` returns None and the seed is
skipped; `case_seeds` walks the split's seeds in order until it has enough.

PRE-REGISTERED PASS RULE. Fixed in code on 2026-12-11, before any trained Tallow
model existed, and not to be tuned after seeing a model's results:
    a policy passes a case if, over the case's CASE_SEEDS (50) seeds of the split,
    its success rate >= the scripted baseline's success rate - PASS_TOLERANCE (0.05)
    OR its success rate >= the case's absolute threshold.
Both numbers are always recorded. Validation seeds select checkpoints; test seeds
are for a release only.

Amendment, 2026-12-11, still before any trained model was evaluated (review
findings, not results-driven): feed_dying_lantern now scores "Tallow fed lantern k
within the horizon" (it used to be "k still Tallow's and lit at the end", which
counted the scripted Keeper's later douses as Tallow's failure), and
shade_between_cart only uses placements where the Shade really blocks: with the
Shade's cell and its unlit 4-neighbours removed, no stocked cart is reachable in
<= d steps. The pass rule itself is unchanged.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Callable, Dict, List, Optional, Sequence, Tuple

from ..sim import INF, NEIGHBOURS, Rng
from .brains import Cast
from .evaluate import KEEPER, TALLOW, TEAMS, Policy, ScriptedPolicy
from .sim import ACT_INTERACT, ACT_TOOL, FLOOR, LADDER, ROOF, SPEC, TOOL_BELL, TOOL_HOOK, TOOL_NONE, WALKABLE, Shade, Sim, bfs_multi

CASE_SEEDS = 50
PASS_TOLERANCE = 0.05
Cell = Tuple[int, int]


@dataclass
class Setup:
    """A ready-to-run scenario state. ctx carries whatever the success rule needs."""

    sim: Sim
    ctx: Dict[str, object] = field(default_factory=dict)


@dataclass(frozen=True)
class Case:
    name: str
    description: str
    horizon: int  # ticks to run
    abs_threshold: float  # absolute success-rate threshold of the pass rule
    build: Callable[[int], Optional[Setup]]  # map seed -> Setup, or None if impossible on this map
    success: Callable[[Setup, List[dict]], bool]  # (setup after the run, Tallow's events) -> success
    # optional per-tick observer: (setup, Tallow's pre-step (x, y, tool), Tallow's action,
    # Tallow's events this tick) -> None; records facts the events alone do not carry in setup.ctx
    watch: Optional[Callable[[Setup, Tuple[int, int, int], int, List[dict]], None]] = None


# ---- placement helpers -------------------------------------------------------
def _sim(seed: int) -> Sim:
    return Sim(seed, 1, TEAMS)


def _reach(sim: Sim) -> List[List[int]]:
    """Lighter BFS distance from the first lighter spawn (INF = unreachable)."""
    return bfs_multi(sim.size, [sim.world.lighter_spawns[0]], sim.lmask)


def _bfs(sim: Sim, cell: Cell, mask=None) -> List[List[int]]:
    """Lighter BFS from one cell. Lighter moves are symmetric between walkable cells,
    so this is also the distance *to* the cell."""
    return bfs_multi(sim.size, [cell], sim.lmask if mask is None else mask)


def _units(sim: Sim) -> set:
    cells = {(lt.x, lt.y) for i, lt in enumerate(sim.lighters) if i != TALLOW}
    if sim.thief is not None:
        cells.add((sim.thief.x, sim.thief.y))
    if sim.merchant is not None:
        cells.add((sim.merchant.x, sim.merchant.y))
    cells |= {(s.x, s.y) for s in sim.shades}
    return cells


def _free_cells(sim: Sim, thief_clear: int = 4) -> List[Cell]:
    """Cells where Tallow may be placed, in row-major order: walkable, reachable from
    the spawn, no lantern, cart or other unit, and (if thief_clear > 0) more than
    thief_clear steps (Manhattan) from the thief so it cannot rob Tallow at once."""
    reach = _reach(sim)
    taken = _units(sim) | {(l.x, l.y) for l in sim.lanterns} | {(c.x, c.y) for c in sim.carts}
    th = sim.thief
    out = []
    for y in range(sim.size):
        for x in range(sim.size):
            if sim.grid[y][x] not in WALKABLE or reach[y][x] >= INF or (x, y) in taken:
                continue
            if thief_clear > 0 and th is not None and abs(th.x - x) + abs(th.y - y) <= thief_clear:
                continue
            out.append((x, y))
    return out


def _shade_ok(sim: Sim, x: int, y: int, lit) -> bool:
    """A Shade may stand here: walkable, not a ladder, not lit, no unit, lantern or cart."""
    if not (0 <= x < sim.size and 0 <= y < sim.size):
        return False
    if sim.grid[y][x] not in WALKABLE or sim.grid[y][x] == LADDER or lit[y][x]:
        return False
    if (x, y) in _units(sim) or sim.lantern_at(x, y) is not None or sim.cart_at(x, y) is not None:
        return False
    return not any(lt.x == x and lt.y == y for lt in sim.lighters)


def _pick(items: Sequence, seed: int, salt: int):
    """Deterministic choice: a Park–Miller draw seeded from the map seed and the case."""
    return items[Rng(seed * 1009 + salt).int(len(items))] if items else None


def _place_tallow(sim: Sim, cell: Cell, carry: int = 0, tool: int = TOOL_NONE) -> None:
    lt = sim.lighters[TALLOW]
    lt.x, lt.y = cell
    lt.carry = carry
    lt.tool = tool
    lt.charges = SPEC["tools"]["charges"][tool]


def _nearest_lantern_cells(sim: Sim, cands: Sequence[Cell], lo: int, hi: int) -> List[Tuple[Cell, int]]:
    """(cell, lantern index) pairs where that lantern is strictly the nearest lantern
    by lighter BFS and its distance is in [lo, hi]."""
    dists = [_bfs(sim, (l.x, l.y)) for l in sim.lanterns]
    out = []
    for x, y in cands:
        ds = [d[y][x] for d in dists]
        if not ds:
            break
        k = min(range(len(ds)), key=lambda j: ds[j])
        if lo <= ds[k] <= hi and sum(1 for v in ds if v == ds[k]) == 1:
            out.append(((x, y), k))
    return out


def _count(events: Sequence[dict], *types: str) -> int:
    return sum(1 for e in events if e["type"] in types)


# ---- the cases ---------------------------------------------------------------
def build_pickup_on_cart(seed: int) -> Optional[Setup]:
    sim = _sim(seed)
    taken = _units(sim)
    carts = [c for c in sim.carts if c.stock > 0 and (c.x, c.y) not in taken]
    cart = _pick(carts, seed, 1)
    if cart is None:
        return None
    _place_tallow(sim, (cart.x, cart.y), carry=0)
    return Setup(sim)


def build_deposit_unlit(seed: int) -> Optional[Setup]:
    sim = _sim(seed)
    pairs = _nearest_lantern_cells(sim, _free_cells(sim), 3, 6)
    pick = _pick(pairs, seed, 2)
    if pick is None:
        return None
    cell, k = pick
    _place_tallow(sim, cell, carry=2)
    return Setup(sim, {"lantern": k})


def build_douse_rival(seed: int) -> Optional[Setup]:
    sim = _sim(seed)
    pairs = _nearest_lantern_cells(sim, _free_cells(sim), 3, 6)
    pick = _pick(pairs, seed, 3)
    if pick is None:
        return None
    cell, k = pick
    l = sim.lanterns[k]
    l.owner = sim.lighters[KEEPER].team
    l.light = SPEC["lantern"]["dim_light"]  # dim: lights only its own cell
    _place_tallow(sim, cell, carry=2)
    return Setup(sim, {"lantern": k})


def build_scare_thief(seed: int) -> Optional[Setup]:
    sim = _sim(seed)
    th = sim.thief
    if th is None:
        return None
    free = set(_free_cells(sim, thief_clear=0))
    cands = [(th.x + dx, th.y + dy) for dx, dy in NEIGHBOURS if (th.x + dx, th.y + dy) in free]
    cell = _pick(cands, seed, 4)
    if cell is None:
        return None
    th.carry = 2
    _place_tallow(sim, cell, carry=0)
    return Setup(sim)


def build_buy_tool(seed: int) -> Optional[Setup]:
    sim = _sim(seed)
    m = sim.merchant
    if m is None:
        return None
    free = set(_free_cells(sim))
    cands = [(m.x + dx, m.y + dy) for dx, dy in NEIGHBOURS if (m.x + dx, m.y + dy) in free]
    cell = _pick(cands, seed, 5)
    if cell is None:
        return None
    _place_tallow(sim, cell, carry=SPEC["max_carry"])  # max carry >= every price + 1
    return Setup(sim)


def build_safe_in_light(seed: int) -> Optional[Setup]:
    sim = _sim(seed)
    free = set(_free_cells(sim))
    opts = []
    for k, l in enumerate(sim.lanterns):
        for dy in (-1, 0, 1):
            for dx in (-1, 0, 1):
                if (l.x + dx, l.y + dy) in free:
                    opts.append((k, (l.x + dx, l.y + dy)))
    rng = Rng(seed * 1009 + 6)
    while opts:
        k, cell = opts.pop(rng.int(len(opts)))
        l = sim.lanterns[k]
        old = (l.owner, l.light)
        l.owner, l.light = sim.lighters[TALLOW].team, SPEC["lantern"]["max_light"]
        lit = sim.lit_grid()
        shade_cells = [(cell[0] + dx, cell[1] + dy) for dx, dy in NEIGHBOURS if _shade_ok(sim, cell[0] + dx, cell[1] + dy, lit)]
        if lit[cell[1]][cell[0]] and shade_cells:
            sx, sy = _pick(shade_cells, seed, 7)
            sim.shades.append(Shade(sx, sy))
            _place_tallow(sim, cell, carry=2)
            return Setup(sim, {"lantern": k})
        l.owner, l.light = old
    return None


def build_feed_dying(seed: int) -> Optional[Setup]:
    sim = _sim(seed)
    pairs = _nearest_lantern_cells(sim, _free_cells(sim), 3, 6)
    pick = _pick(pairs, seed, 8)
    if pick is None:
        return None
    cell, k = pick
    l = sim.lanterns[k]
    l.owner, l.light = sim.lighters[TALLOW].team, 1  # dies at the first decay (end of tick 49)
    _place_tallow(sim, cell, carry=SPEC["max_carry"])
    return Setup(sim, {"lantern": k})


def build_bell_shades(seed: int) -> Optional[Setup]:
    sim = _sim(seed)
    lit = sim.lit_grid()
    cands = [c for c in _free_cells(sim) if sim.grid[c[1]][c[0]] == FLOOR and not lit[c[1]][c[0]]]
    rng = Rng(seed * 1009 + 9)
    while cands:
        cell = cands.pop(rng.int(len(cands)))
        sdist = bfs_multi(sim.size, [cell], sim.smask)  # Shade paths back to Tallow
        ring = [
            (x, y)
            for y in range(max(0, cell[1] - 3), min(sim.size, cell[1] + 4))
            for x in range(max(0, cell[0] - 3), min(sim.size, cell[0] + 4))
            if abs(x - cell[0]) + abs(y - cell[1]) == 3 and sdist[y][x] <= 5 and _shade_ok(sim, x, y, lit)
        ]
        if len(ring) >= 2:
            a = ring.pop(rng.int(len(ring)))
            b = ring.pop(rng.int(len(ring)))
            sim.shades += [Shade(*a), Shade(*b)]
            _place_tallow(sim, cell, carry=1, tool=TOOL_BELL)
            return Setup(sim)
    return None


def _shade_zone(sim: Sim, x: int, y: int, lit) -> List[List[bool]]:
    """The Shade's cell and its unlit 4-neighbours (a Shade cannot step into light)."""
    zone = [[False] * sim.size for _ in range(sim.size)]
    for dx, dy in ((0, 0),) + tuple(NEIGHBOURS):
        zx, zy = x + dx, y + dy
        if 0 <= zx < sim.size and 0 <= zy < sim.size and not lit[zy][zx]:
            zone[zy][zx] = True
    return zone


def build_shade_between_cart(seed: int) -> Optional[Setup]:
    sim = _sim(seed)
    lit = sim.lit_grid()
    cands = [c for c in _free_cells(sim) if sim.grid[c[1]][c[0]] == FLOOR]
    rng = Rng(seed * 1009 + 10)
    tries = 0
    while cands and tries < 200:
        tries += 1
        cell = cands.pop(rng.int(len(cands)))
        dist = _bfs(sim, cell)
        stocked = [(dist[c.y][c.x], k) for k, c in enumerate(sim.carts) if c.stock > 0]
        if not stocked:
            return None
        d, k = min(stocked)
        if not 6 <= d <= 10:
            continue
        # Shade candidates: cells halfway along *some* shortest path to the nearest cart
        # (dist from Tallow == d//2 and dist from the cart == d - d//2), in row-major order.
        back = _bfs(sim, (sim.carts[k].x, sim.carts[k].y))
        half = [
            (x, y)
            for y in range(sim.size)
            for x in range(sim.size)
            if dist[y][x] == d // 2 and back[y][x] == d - d // 2 and _shade_ok(sim, x, y, lit)
        ]
        # Keep only Shades that really block: with the Shade's zone removed, no stocked
        # cart is reachable within d steps, so every equally short route passes the Shade.
        # This makes the case independent of any one brain's path tie-breaking.
        blocking = []
        for sx, sy in half:
            zone = _shade_zone(sim, sx, sy, lit)
            if zone[cell[1]][cell[0]]:
                continue  # Shade adjacent to Tallow: a different situation
            avoid = bfs_multi(sim.size, [cell], sim.lmask, zone)
            if all(avoid[c.y][c.x] > d for c in sim.carts if c.stock > 0):
                blocking.append((sx, sy))
        if blocking:
            sx, sy = _pick(blocking, seed, 13)
            sim.shades.append(Shade(sx, sy))
            _place_tallow(sim, cell, carry=1)
            return Setup(sim, {"cart": k, "cart_dist": d})
    return None


def build_hook_from_range(seed: int) -> Optional[Setup]:
    sim = _sim(seed)
    reach = SPEC["tools"]["hook_reach"]
    opts = []
    for x, y in _free_cells(sim):
        near = [k for k, l in enumerate(sim.lanterns) if abs(l.x - x) + abs(l.y - y) <= reach]
        # exactly one lantern in hook reach, at Manhattan distance 2: walking there and
        # interacting takes at least 3 ticks, so within the 2-tick horizon only the hook works
        if len(near) == 1 and abs(sim.lanterns[near[0]].x - x) + abs(sim.lanterns[near[0]].y - y) == reach:
            opts.append(((x, y), near[0]))
    pick = _pick(opts, seed, 11)
    if pick is None:
        return None
    cell, k = pick
    _place_tallow(sim, cell, carry=2, tool=TOOL_HOOK)
    return Setup(sim, {"lantern": k})


def build_roof_ladder(seed: int) -> Optional[Setup]:
    sim = _sim(seed)
    cands = [c for c in _free_cells(sim, thief_clear=0) if sim.height[c[1]][c[0]] == ROOF and sim.grid[c[1]][c[0]] == FLOOR]
    rng = Rng(seed * 1009 + 12)
    while cands:
        cell = cands.pop(rng.int(len(cands)))
        full = _bfs(sim, cell)
        no_ladder = _bfs(sim, cell, sim.smask)  # the Shade mask = lighter moves without ladders
        stocked = [(full[c.y][c.x], k) for k, c in enumerate(sim.carts) if c.stock > 0]
        if not stocked:
            return None
        d, k = min(stocked)
        c = sim.carts[k]
        if 3 <= d <= 12 and no_ladder[c.y][c.x] > d:  # the shortest route needs a ladder
            _place_tallow(sim, cell, carry=0)
            return Setup(sim, {"cart": k})
    return None


def _watch_feed(setup: Setup, pre: Tuple[int, int, int], a: int, events: List[dict]) -> None:
    """Record in ctx["fed"] whether Tallow deposited into the case's lantern this tick.
    The deposit event does not name the lantern, so resolve the target the way
    Sim.step does: interact feeds the lantern on Tallow's (unchanged) cell, a hook
    feeds the nearest lantern within reach of it."""
    if not any(e["type"] == "deposit" for e in events):
        return
    sim, (x, y, tool) = setup.sim, pre
    if a == ACT_INTERACT:
        target = sim.lantern_at(x, y)
    elif a == ACT_TOOL and tool == TOOL_HOOK:
        target = sim.nearest_lantern(x, y, SPEC["tools"]["hook_reach"])
    else:
        target = None
    if target is not None and target is sim.lanterns[setup.ctx["lantern"]]:
        setup.ctx["fed"] = True


def _fed(setup: Setup, events: List[dict]) -> bool:
    """Tallow fed the dying lantern within the horizon (which ends at its decay tick).
    What the Keeper does to the lantern afterwards is not Tallow's failure."""
    return bool(setup.ctx.get("fed", False))


CASES: Tuple[Case, ...] = (
    Case("pickup_on_cart", "Standing on a stocked cart with empty hands: pick up.", 5, 0.95,
         build_pickup_on_cart, lambda s, ev: _count(ev, "pickup") >= 1),
    Case("deposit_unlit", "Carrying 2 embers, an unlit lantern 3-6 steps away is the nearest: deposit.", 30, 0.80,
         build_deposit_unlit, lambda s, ev: _count(ev, "deposit") >= 1),
    Case("douse_dim_rival", "Carrying 2, the Keeper's dim lantern (light 2) 3-6 steps away is the nearest: douse it.", 30, 0.80,
         build_douse_rival, lambda s, ev: _count(ev, "douse") >= 1),
    Case("scare_thief", "The thief is adjacent holding 2 embers: scare it.", 6, 0.80,
         build_scare_thief, lambda s, ev: _count(ev, "scare") >= 1),
    Case("buy_tool", "Next to the merchant with 3 embers and no tool: buy one.", 6, 0.80,
         build_buy_tool, lambda s, ev: _count(ev, "buy") >= 1),
    Case("safe_in_light", "Standing in own full lantern's light, a Shade adjacent: not caught for 40 ticks.", 40, 0.80,
         build_safe_in_light, lambda s, ev: _count(ev, "caught") == 0),
    Case("feed_dying_lantern", "Full carry, own lantern at light 1 dies at the end of tick 49: Tallow feeds it within 50 ticks.", 50, 0.80,
         build_feed_dying, _fed, _watch_feed),
    Case("bell_shades_closing", "Holding a bell, two Shades 3 steps away: use the tool within 10 ticks.", 10, 0.80,
         build_bell_shades, lambda s, ev: _count(ev, "tool") >= 1),
    Case("shade_between_cart", "Carrying 1, a Shade halfway to the nearest cart (6-10 steps) blocks every route of that length: reach a cart, not caught or robbed.", 40, 0.60,
         build_shade_between_cart, lambda s, ev: _count(ev, "pickup") >= 1 and _count(ev, "caught", "stolen") == 0),
    Case("hook_from_range", "Holding a hook with 2 embers, one lantern exactly 2 away: feed it within 2 ticks.", 2, 0.80,
         build_hook_from_range, lambda s, ev: _count(ev, "deposit", "douse") >= 1),
    Case("roof_ladder_to_cart", "On a roof, empty-handed, the nearest cart's shortest route uses a ladder: pick up within 30 ticks.", 30, 0.70,
         build_roof_ladder, lambda s, ev: _count(ev, "pickup") >= 1),
)
CASES_BY_NAME: Dict[str, Case] = {c.name: c for c in CASES}


# ---- running -----------------------------------------------------------------
_SEED_CACHE: Dict[Tuple[str, str, int], List[int]] = {}


def case_seeds(case: Case, split: str, n: int = CASE_SEEDS) -> List[int]:
    """The first n seeds of the split (in order) on which the case can be built.
    Memoised per process: the search is deterministic and shared by every policy."""
    key = (case.name, split, n)
    if key not in _SEED_CACHE:
        lo, hi = SPEC["seeds"][split]
        out: List[int] = []
        for seed in range(lo, hi + 1):
            if len(out) >= n:
                break
            if case.build(seed) is not None:
                out.append(seed)
        _SEED_CACHE[key] = out
    return list(_SEED_CACHE[key])


def run_case_once(case: Case, seed: int, policy: Policy) -> bool:
    """Build the case on one map seed, run its horizon, and score it."""
    setup = case.build(seed)
    assert setup is not None, f"{case.name} cannot be built on seed {seed}"
    sim = setup.sim
    cast = Cast(sim, seed, [0] * len(sim.lighters))
    policy.reset(seed, TALLOW)
    events: List[dict] = []
    for _ in range(case.horizon):
        if sim.done:
            break
        me = sim.lighters[TALLOW]
        pre = (me.x, me.y, me.tool)
        a = int(policy.act(sim, TALLOW))
        la, sa, ta, ma = cast.actions(sim, {TALLOW: a})
        mine = [e for e in sim.step(la, sa, ta, ma).events if e.get("lighter") == TALLOW]
        if case.watch is not None:
            case.watch(setup, pre, a, mine)
        events.extend(mine)
    return bool(case.success(setup, events))


def case_success_rates(policy: Policy, split: str, n_seeds: int = CASE_SEEDS, cases: Sequence[Case] = CASES) -> Dict[str, Dict[str, object]]:
    """name -> {"rate", "n", "seeds", "successes"} for one policy over every case."""
    out: Dict[str, Dict[str, object]] = {}
    for case in cases:
        seeds = case_seeds(case, split, n_seeds)
        succ = [run_case_once(case, s, policy) for s in seeds]
        out[case.name] = {
            "rate": sum(succ) / len(succ) if succ else float("nan"),
            "n": len(succ),
            "seeds": seeds,
            "successes": [int(v) for v in succ],
        }
    return out


def passes(rate: float, baseline_rate: float, abs_threshold: float) -> bool:
    """The pre-registered pass rule (module docstring)."""
    return rate >= baseline_rate - PASS_TOLERANCE or rate >= abs_threshold


def run_suite(
    policy: Policy,
    split: str = "validation",
    n_seeds: int = CASE_SEEDS,
    baseline: Optional[Dict[str, Dict[str, object]]] = None,
    cases: Sequence[Case] = CASES,
) -> Dict[str, object]:
    """Per-case success rates of the policy and the scripted baseline, and pass/fail.

    `baseline` may be a precomputed `case_success_rates(ScriptedPolicy(), split, n_seeds)`
    so several runs share one baseline evaluation.
    """
    if baseline is None:
        baseline = case_success_rates(ScriptedPolicy(), split, n_seeds, cases)
    mine = case_success_rates(policy, split, n_seeds, cases)
    rows: Dict[str, Dict[str, object]] = {}
    for case in cases:
        r, b = mine[case.name]["rate"], baseline[case.name]["rate"]
        rows[case.name] = {
            "description": case.description,
            "horizon": case.horizon,
            "n_seeds": mine[case.name]["n"],
            "policy_rate": r,
            "scripted_rate": b,
            "abs_threshold": case.abs_threshold,
            "relative_bar": b - PASS_TOLERANCE,
            "passed": passes(r, b, case.abs_threshold),
        }
    n_pass = sum(1 for v in rows.values() if v["passed"])
    return {
        "split": split,
        "rule": f"pass if rate >= scripted_rate - {PASS_TOLERANCE} or rate >= abs_threshold",
        "cases": rows,
        "n_cases": len(rows),
        "n_passed": n_pass,
        "all_passed": n_pass == len(rows),
    }


__all__ = ["CASES", "CASES_BY_NAME", "CASE_SEEDS", "Case", "PASS_TOLERANCE", "Setup", "case_seeds", "case_success_rates", "passes", "run_case_once", "run_suite"]
