# Lanternfall simulation spec (v1.0.0)

The game (TypeScript, `apps/web/lib/sim/`) and the training environment (Python, `training/lanternfall/`) implement **exactly** these rules. All constants live in [`apps/web/lib/sim/env_spec.json`](../apps/web/lib/sim/env_spec.json). Golden files in `shared/golden/`, produced by Python, are checked by TypeScript tests in CI.

Everything is **integer and deterministic**. Floats appear only in observations and rewards.

## Random numbers
Park–Miller "minimal standard" RNG:
- **Init:** `s = seed mod 2147483647`; if `s <= 0`, add 2147483646.
- **`next()`:** `s = (s * 16807) mod 2147483647`; return `s`.
- **`int(n)`:** `next() mod n`.

Map generation uses an RNG seeded with `seed`. Gameplay (Shade moves) uses a separate RNG seeded with `seed * 7919 + 1`. Each brain owns its own RNG, seeded with `seed * 31 + lighter_index + 1`.

## Grid
- **Size:** 24×24, indexed `grid[y][x]`. y grows southward, so "north" is `y-1`.
- **Cell types:** FLOOR 0, BLOCK 1, WATER 2, BRIDGE 3, VOID 4. Only FLOOR and BRIDGE are walkable.
- **Neighbour order everywhere:** N, S, E, W, i.e. `(0,-1)`, `(0,1)`, `(1,0)`, `(-1,0)`.

## Map generation (in this exact order of RNG draws)
1. **Base:** all cells FLOOR; the border ring becomes VOID.
2. **Canal:** `cy = canal_row_min + int(canal_row_span)`. Cells `(x, cy)` for `x = 1..22` become WATER.
3. **Bridges:** `nb = 1 + int(max_bridges)`. For each bridge: `bx = 2 + int(20)`, and `(bx, cy)` becomes BRIDGE.
4. **Tower:** the four tower cells become BLOCK.
5. **Stalls:** `stall_attempts` attempts. Each attempt draws `x = 1 + int(21)`, then `y = 1 + int(22)`.
   - **Candidate:** cells `(x,y)` and `(x+1,y)` would be BLOCK, and `(x, y+1)` is the lantern cell.
   - **Accept only if:** the lantern count is below `max_lanterns`; all three cells are FLOOR; none of them is a lantern cell; none is within Chebyshev `spawn_clearance` of any spawn (Keeper, agent or Shade spawns); and `(x, y+1)` is inside the grid.
   - **On acceptance:** the two stall cells become BLOCK and the lantern `{x, y: y+1, owner: -1, light: 0}` is appended.
6. **Carts:** up to `cart_attempts` attempts, stopping once `cart.count` carts are placed. Each attempt draws `x = 1 + int(22)`, then `y = 1 + int(22)`.
   - **Accept if:** the cell is FLOOR, not a lantern cell, not a cart cell, and not within spawn clearance of any spawn.
   - **On acceptance:** append the cart `{x, y, stock: max_stock}`.
7. **Reachability:** BFS over walkable cells from `spawn_keeper`. Remove, keeping the original order, every lantern and cart whose cell is unreachable.

## Entities
- **Lighters** (index 0 = Keeper, index 1 = agent):
  - fields: `x, y, carry, stun, team, score`;
  - index 0 starts at `spawn_keeper`, index 1 at `spawn_agent`;
  - teams: in race mode 0 and 1; in co-op both are 0.
- **Shades:** `x, y, sated`.
- **Lit cell:** any cell within Chebyshev `lit_radius` of a lantern with `light > 0`.
- **Shade-walkable cell:** walkable and not lit.

## Step (tick `t = state.tick`, actions `a[i]` for each lighter)
1. **Lighters,** in index order:
   - If `stun > 0`: `stun -= 1` and skip this lighter.
   - **Moves 1–4:** move if the target cell is walkable. Lighters may share cells.
   - **Interact (5),** first match wins:
     1. On a cart with `stock > 0` and `carry < max_carry`: `carry += 1`, `stock -= 1`. Event: pickup.
     2. On a lantern with `carry > 0`: `carry -= 1`, then:
        - **Douse:** the lantern has `owner >= 0`, `owner != team` and `light > 0`. Set `light = max(0, light - light_per_ember)`; if `light == 0`, set `owner = -1`. Event: douse.
        - **Deposit:** otherwise. Set `owner = team` and `light = min(max_light, light + light_per_ember)`. Event: deposit.
     3. Otherwise nothing happens.
2. **Shades,** in index order:
   - If `sated > 0`: `sated -= 1` and continue.
   - If `t mod move_every != 0`: continue.
   - **Target:** run BFS from the shade's cell (always the start, with distance 0), expanding only into shade-walkable cells. The target is the lighter with the smallest distance; ties go to the lower index. Unreachable lighters are ignored.
   - **Random draw:** always draw `r = int(100)`.
     - **Random move** (`r < random_move_pct`): draw `d = int(4)` and move in neighbour order `d` if that cell is shade-walkable.
     - **Chase** (otherwise, if a target exists): run BFS from the target's cell (start, distance 0), expanding only into shade-walkable cells. Unvisited cells have distance INF = 1,000,000,000. Let `best` be the distance of the shade's own cell. Scan the neighbours in N, S, E, W order and move to the first one that is shade-walkable with a distance strictly below `best`, updating `best` as you scan.
3. **Contacts:** for each shade in order, the first lighter, in index order, on the same cell with `stun == 0` is caught:
   - event: `ember_lost × carry`;
   - the lighter gets `carry = 0` and `stun = stun_ticks`;
   - the shade gets `sated = sated_ticks`.
4. **Decay:** if `(t+1) mod decay_every == 0`, every lantern loses 1 light (to a minimum of 0). A lantern at 0 gets `owner = -1`.
5. **Refill:** if `(t+1) mod refill_every == 0`, every cart gets `stock = min(max_stock, stock+1)`.
6. **Spawn:** the target count is the count of the last schedule entry whose tick ≤ `t+1`. While there are fewer shades than the target, append a shade at `spawns[len(shades) mod 3]` with `sated = 0`.
7. **Advance:** `tick = t+1`. When `tick == ticks_per_night` the night is done. Each lantern with `light > 0` and `owner >= 0` gives its owner team the dawn bonus.

## Scoring and reward
- **Team score:** +1 per deposit, +1 per douse, + the dawn bonus per lantern.
- **Lighter score** (stored on the lighter and hashed): +1 per deposit, +1 per douse.
- **Event reward:** pickup +0.1, deposit +1, douse +1, −0.3 per ember lost.
- **Team reward each step:** the sum of the event rewards of the team's lighters. On the final step, add `dawn_bonus_per_lantern` × the team's lit lanterns.
- **Each lighter receives its team's reward.** In race mode that is just its own; in co-op both lighters receive the same team total.

## Observation (64 float32 values for lighter `i`)
1. **Rays (48 values):** 8 directions in spec order. Step `k = 1..ray_range` along each direction:
   - **Wall:** stop at the first cell that is out of bounds or not walkable. The wall channel is `k/range`, or 1.0 if no wall is hit.
   - **Object channels:** for cells before the wall, record the first `k` for each channel:
     - `cart` (a cart with `stock > 0`);
     - `lantern_target` (a lantern where `owner != team`, or where `owner == team` and `light < max_light`, *excluding* rival-owned lit lanterns);
     - `lantern_rival` (`owner >= 0`, `owner != team`, `light > 0`);
     - `shade`;
     - `other_lighter`.
   - Each object channel is `k/range`, or 1.0 if nothing is found.
   - Layout is direction-major: `[wall, cart, lantern_target, lantern_rival, shade, other_lighter]`.
2. **Scalars (7 values):**
   - `carry/max_carry`
   - `stun > 0 ? 1 : 0`
   - `tick/ticks_per_night`
   - own-team lit lanterns `/ max(1, n_lanterns)`
   - rival lit lanterns `/ max(1, n_lanterns)` (0 in co-op)
   - co-op flag
   - the other lighter's `carry/max_carry`
3. **Nearest vectors (9 values),** for stocked carts, then lanterns that are a target or a rival, then shades:
   - `(dx/grid, dy/grid, 1)` for the nearest by squared Euclidean distance (ties go to the earlier list index);
   - `(0, 0, 0)` if none exists.

Every value is computed in double precision and then rounded to float32.

## State hash (for parity)
FNV-1a over 32-bit integers: `h = 2166136261`; for each value `v`: `h = ((h xor v) * 16777619) mod 2^32`.
- **Per-tick sequence:**
  - `tick`;
  - for each lighter: `x, y, carry, stun, score`;
  - for each lantern: `owner+1, light`;
  - for each cart: `stock`;
  - `len(shades)`, then for each shade: `x, y, sated`.
- **Map hash:** every grid cell row by row, then each lantern's `x, y`, then each cart's `x, y`.
