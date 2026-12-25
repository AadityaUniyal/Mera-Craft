# Lanternfall simulation spec v2 (2.0.0)

The rules for the v2 world: districts, two height levels, and four agent roles. Two implementations follow it rule for rule:
- the Python reference in `training/lanternfall/v2/`;
- the TypeScript twin in `apps/web/lib/sim2/`.

Constants live in [`apps/web/lib/sim2/env_spec.json`](../apps/web/lib/sim2/env_spec.json). Golden files in `shared/golden/v2/`, written by `training/scripts/make_golden_v2.py`, are replayed by `apps/web/lib/sim2/parity.test.ts` in CI.

v1 (`docs/SIM_SPEC.md`) still drives the Week 2 grey-box at `/play` until the game moves to v2.

Everything is **integer and deterministic**. Floats appear only in observations and rewards.

## Shared conventions (unchanged from v1)
- Park–Miller RNG, `int(n) = next() mod n`, FNV-1a hashing over 32-bit integers.
- Neighbour order is always N, S, E, W, i.e. `(0,-1)`, `(0,1)`, `(1,0)`, `(-1,0)`. Actions 1–4 move in that order.
- `INF = 1,000,000,000` for unreached BFS cells.

**RNG streams:**
- map generation: `seed`;
- gameplay (merchant offers): `seed*7919+1`;
- each brain: `seed*31 + slot + 1`. Slots are the lighter index 0–5, Shades 100, thief 200, merchant 300.

## World

### Size and cells
- The world is `n×n` districts (`n` ∈ {1, 2, 3}) of `D = 24` cells, so it is `24n` cells square, indexed `grid[y][x]`.
- **Cell types:** FLOOR 0, BLOCK 1, WATER 2, BRIDGE 3, VOID 4, RAMP 5, LADDER 6. Walkable: FLOOR, BRIDGE, RAMP, LADDER.
- **Height:** 0 for WATER and VOID; 1 for street; 2 for roof.

### Moving
A move from `a` to an in-bounds neighbour `b` is allowed when:
- `b` is walkable;
- and either the heights are equal, or one of the two cells is a connector.
  - Connectors for **lighters, the thief and the merchant** are RAMP or LADDER.
  - Connectors for **Shades** are RAMP only, and Shades may never enter a LADDER cell.
- Shades also refuse lit cells; this is checked at move time.

### District types
The nine types are `hub, row, canal, alley, wharf, rooftops, gardens, vaults, bell`. Their parameters are in `district_params`.

**Layout (map RNG):**
- `n = 1`: one type, `TYPES[int(9)]`.
- `n ≥ 2`: Fisher–Yates shuffle of the eight non-hub types (`for i = 7..1: j = int(i+1); swap`).
  - `n = 2` uses the first four.
  - `n = 3` uses the first four, then `hub` (the centre), then the last four.
- A fixed layout can be passed instead; no draw is made then.

### Generation order
1. **Fill.** Every cell is FLOOR at height 1. The world's outer ring becomes VOID at height 0.
2. **Spawns.**
   - The spawn district is `hub` if present, else district 0.
   - Lighter spawns are `lighter_spawns`, offset into the spawn district.
   - Shade spawns are listed slot-major: for each of the 3 `shade_spawns`, for each district in row-major order. The first Shades therefore spread across districts.
3. **Districts,** in row-major order, using local coordinates `0..23` offset by the district origin:
   1. **Canal** (if `canal`):
      - `cy = 16 + int(3)`; cells `x = 1..22` at row `cy` become WATER.
      - `1 + int(max_bridges)` bridges at `x = 2 + int(20)` become BRIDGE (height 1).
   2. **Pool** (if `pool`, no draws):
      - WATER on the ring `7 ≤ x,y ≤ 16` outside `9..14`;
      - a BLOCK bell at `11..12 × 11..12`;
      - BRIDGE cells `(11,7) (11,8) (12,15) (12,16) (7,12) (8,12) (15,11) (16,11)`.
   3. **Tower** (if `tower`): the four `tower` cells become BLOCK.
   4. **Roofs.** Up to `roof_attempts` attempts, stopping after `roofs` placed. Each attempt draws:
      - `w = 3 + int(4)`, `h = 3 + int(3)`, `x = 1 + int(24-w-1)`, `y = 1 + int(24-h-1)`.
      - **Accept** if every cell of the rectangle is FLOOR at height 1 and not within Chebyshev `spawn_clearance` of any spawn. The cells become height 2.
      - **Connector candidates** are the cells bordering the rectangle, in this order: north edge west→east, south edge, west edge north→south, east edge. A candidate must have local coordinates in `1..22`, be FLOOR at height 1, and not be near a spawn.
      - Then `ramps` times: if any candidates are left, remove candidate `int(len)` and make it RAMP. Then `ladders` times the same, making LADDER.
   5. **Stalls.** `stall_attempts` attempts. Each draws `x = 1 + int(21)`, `y = 1 + int(22)` (draws happen even once the district is full).
      - **Accept** if:
        - the district has fewer than `max_lanterns` lanterns;
        - the three cells `(x,y) (x+1,y) (x,y+1)` are FLOOR and all at the same height;
        - none of them is a lantern cell or near a spawn.
      - On acceptance, the first two cells become BLOCK and a lantern `{owner −1, light 0, oil 0}` goes at `(x, y+1)`. Roof stalls are allowed.
   6. **Carts.** Up to `cart_attempts` attempts, stopping after `carts` placed. Each draws `x = 1 + int(22)`, `y = 1 + int(22)`.
      - **Accept** if the cell is FLOOR at height 1 (never on roofs), not a lantern or cart cell, and not near a spawn.
4. **Thief and merchant spawns** (no draws):
   - The thief starts from `thief_spawn` in the `alley` district, else in the last district.
   - The merchant starts from `merchant_spawn` in the `wharf` district, else in the spawn district.
   - Each is resolved by BFS over all cells (ignoring walls, neighbour order N, S, E, W) to the first FLOOR cell at height 1 that holds no lantern or cart.
5. **Reachability.** BFS with lighter movement rules from lighter spawn 0. Unreachable lanterns and carts are removed, keeping the original order.

## Units
- **Lighters** (1–6; Keepers, Tallow, Wick, ...): `x, y, team, carry, stun, score, tool, charges`. Lighter `i` starts at `lighter_spawns[i]`.
- **Shades:** `x, y, sated`. They spawn during the night.
- **Thief** (optional, one): `x, y, carry, stun, score`.
- **Merchant** (optional, one): `x, y, home (hx, hy), offer, price, sales`.
  - At creation it draws its first offer: `offer = 1 + int(4)` from the gameplay RNG, and `price = tools.price[offer]`.
- **Timed objects:** lures (bell), smoke clouds and pings: `x, y, ttl` (pings also store `owner`).
- **Lit cells:** a lantern with `light > dim_light` lights Chebyshev radius `lit_radius`. A lantern with `0 < light ≤ dim_light` lights only its own cell.
- **Smoked cells:** any cell within Chebyshev 1 of a smoke cloud.
- **Alone:** lighter `i` is alone if no other lighter is within Manhattan `alone_radius`.

## Actions
| Unit | Actions |
|---|---|
| Lighter | 0 stay, 1–4 move, 5 interact, 6 use tool, 7 ping |
| Shade | 0 stay, 1–4 move |
| Thief | 0 stay, 1–4 move, 5 interact |
| Merchant | 0 stay, 1–4 move |

## Step (tick `t`)
1. **Lighters,** in index order. If `stun > 0`: `stun -= 1` and skip.
   - **Move (1–4):** if allowed.
   - **Interact (5),** first match wins:
     1. On a cart with stock and `carry < max_carry`: pick up 1. Event: `pickup`.
     2. On a lantern with `carry > 0`: **feed**, using the v1 douse/deposit rule.
     3. Thief not stunned within Manhattan 1: **scare.**
        - `give = min(thief.carry, max_carry − carry)` goes to the lighter.
        - The thief's carry becomes 0 and its stun becomes `thief.stun_ticks`.
        - Event: `scare`.
     4. Merchant within Manhattan 1, no tool held, and `carry ≥ price`: **buy.**
        - `carry −= price`; `tool = offer`; `charges = tools.charges[offer]`; `sales += price`.
        - Event: `buy`.
   - **Use tool (6),** if holding one:
     - **Hook:** feed the nearest lantern within Manhattan `hook_reach` (ties go to the lower index), if `carry > 0`.
     - **Bell:** add a lure at your cell for `bell_ticks`.
     - **Smoke:** add a smoke cloud at your cell for `smoke_ticks`.
     - **Oil:** set `oil = oil_ticks` on the nearest lantern within Manhattan 1.
     - If the tool was used: event `tool`, and `charges −= 1`. At 0 charges the tool is gone.
   - **Ping (7):** replace your ping with one at your cell for `ping_ticks`. Event: `ping`.
2. **Thief.** If `stun > 0`: `stun −= 1`.
   - **Move:** only when `t mod thief.move_every == 0`.
   - **Interact,** first match wins:
     1. On a cart with stock and below its own max carry: steal 1. Event: `cart_stolen`.
     2. Merchant within Manhattan 1 and carrying embers: sell everything. Both `score` and the merchant's `sales` increase by the carry. Event: `sell`.
     3. Below max carry: steal 1 ember from the first lighter, in index order, that is within Manhattan 1, carrying embers, not stunned and alone. Event: `stolen`.
3. **Merchant.** It moves only when `t mod merchant.move_every == 0`, and only if the target cell is within Chebyshev `home_radius` of home.
4. **Shades.** The lit grid is computed once, here.
   - For each Shade in order: if `sated > 0`, `sated −= 1` and continue. Unless `t mod move_every == 0`, continue.
   - **Move** if allowed and the target cell is not lit.
   - **Drain:** then drain the first lantern, in index order, with `0 < light ≤ dim_light` within Manhattan 1: `light −= 1`, and `owner = −1` at 0. Set `sated = sated_ticks`. Event: `drain`.
5. **Contacts.** For each Shade that is not sated: the first lighter, in index order, on its cell and not stunned is caught.
   - Event: `caught` with `lost = carry`.
   - The lighter's `carry` becomes 0 and its `stun` becomes `stun_ticks`.
   - The Shade's `sated` becomes `sated_ticks`.
6. **Decay.** If `(t+1) mod decay_every == 0`: every lantern with `oil == 0` and `light > 0` loses 1. At 0 its owner becomes −1.
7. **Refill.** As in v1.
8. **Timers.** Oil −1 on oiled lanterns. Lures, smokes and pings: `ttl −1`; those at 0 are removed, keeping order.
9. **Offer.** If `(t+1) mod offer_every == 0`, the merchant draws a new offer.
10. **Spawn.**
    - The target count is the last schedule entry with tick ≤ `t+1`, multiplied by `n`.
    - New Shades are appended at `shade_spawns[len mod len(shade_spawns)]`.
11. **Advance.** `tick = t+1`; the night is done at `ticks_per_night`.

## Scores and rewards
- **Team score:** the sum of the team's lighters' `score` (+1 per deposit or douse), plus `dawn_bonus_per_lantern` × lit lanterns owned by the team at the end.
- **Thief score:** embers sold. **Merchant sales:** embers received.
- **Rewards each step** (`reward` in the spec):
  - Lighter teams: pickup, deposit, douse, `ember_lost × lost`, `ember_stolen`, `scare`, and the dawn bonus on the final step. Every lighter receives its team's total.
  - Shades (shared by the whole team): `ember_lost × lost` per catch, plus `drain`.
  - Thief: `steal` per theft, `sell × n`, and `scared` when scared.
  - Merchant: `sale` × embers received from buys and sells.

## Observation (2,207 float32 values, the same layout for every role)
1. **Patch:** 18 channels × 11×11 cells, centred on the viewer (`R = 5`), stored channel-major, then row (north→south), then column (west→east). Cells outside the world have `out = 1` and `blocked = 1`; everything else is 0.

   | # | Channel | Value |
   |---|---|---|
   | 0 | out | 1 if VOID or outside |
   | 1 | blocked | 1 if not walkable |
   | 2 | water | 1 if WATER |
   | 3 | height | height / 2 |
   | 4 | connector | LADDER 1, RAMP 0.5 |
   | 5 | lantern_own | light/max_light for lit lanterns owned by the viewer's team (lighters only) |
   | 6 | lantern_other | light/max_light for other owned lanterns (all owned lanterns for non-lighters) |
   | 7 | lantern_unlit | 1 for lanterns at light 0 |
   | 8 | cart | stock / max_stock |
   | 9 | ally | min(same-team lighters, excluding yourself, 2) / 2 (lighters only) |
   | 10 | rival | min(other-team lighters, 2) / 2 (all lighters for non-lighters) |
   | 11 | shade | min(Shades excluding yourself, 2) / 2 |
   | 12 | thief | 1 (not yourself) |
   | 13 | merchant | 1 (not yourself) |
   | 14 | lit | 1 if lit |
   | 15 | smoke | 1 if smoked |
   | 16 | lure | 1 at a lure |
   | 17 | ping | 1 at a ping |

   **Smoke:** if the viewer's own cell is not smoked, channels 10–12 are 0 on smoked cells.
2. **Scalars (20):**

   | # | Scalar | Value |
   |---|---|---|
   | 0 | carry | carry / max (lighter, thief) |
   | 1 | stunned | stunned, or sated for Shades |
   | 2 | night_frac | tick / ticks_per_night |
   | 3 | own_lit_frac | own team's lit lanterns / max(1, lanterns) (lighters) |
   | 4 | other_lit_frac | other owned lit lanterns / max(1, lanterns) (any owner for non-lighters) |
   | 5–8 | tool | one-hot: hook, bell, smoke, oil |
   | 9 | charges | charges / 5 |
   | 10 | my_height | own height / 2 |
   | 11–14 | role | one-hot: lighter, shade, thief, merchant |
   | 15–18 | offer | merchant offer, one-hot |
   | 19 | offer_price | price / 2 |
3. **Far vectors (9):** `(dx/size, dy/size, 1)` to the nearest item by squared Euclidean distance (ties go to the earlier list index), or `(0,0,0)` if there is none.
   - stocked carts;
   - lanterns: v1 targets or rivals for lighters; lit lanterns for the others;
   - Shades, excluding yourself.

   **Amendment (2026-12-14), Shade viewers only.** The first two vectors are replaced. The layout and the
   values for other roles are unchanged.
   - Nearest lighter with `carry > 0` and `stun == 0` within squared Euclidean distance `sense_radius²`
     (prey);
   - nearest lantern with `0 < light ≤ dim_light` (drainable);
   - Shades, excluding yourself (unchanged).

   **Why:** before the amendment, a Shade saw lighters only inside its 11×11 patch, while the scripted Shade
   team senses lighters up to `sense_radius` = 16 cells away. A 100k-decision MAPPO pilot on the old
   observation learned to drain lanterns but not to hunt; see docs/TRAINING.md, Week 5.

Values are computed in double precision and rounded to float32.

## Baseline brains (`brains.py` / `brains.ts`)
- **Scripted lighter** (`eps_pct` chance of a uniform random action), checking in this order:
  1. use a bell or smoke when a Shade is within 3;
  2. flee a Shade within 2 when standing on an unlit cell;
  3. pick up on a cart, or feed a target lantern;
  4. scare a thief that holds embers;
  5. hook a target lantern within reach;
  6. oil an own lantern with light ≥ 4;
  7. buy when next to the merchant with at least `price + 1` embers;
  8. otherwise path toward the nearest goal.
  
  **Pathing** uses a layered BFS (lighter movement rules) that stops at the first layer holding a goal, or after `brain.search_depth` layers. In that layer, target lanterns (only when carrying) beat stocked carts (only when there is room), then the lower index wins. The first step is found by walking back from the goal through cells whose distance drops by 1 (N, S, E, W order).
- **Shade team** (one RNG for all Shades). It acts only on move ticks.
  - Field: a multi-source BFS from non-stunned, non-smoked lighters (Shade movement rules, unlit cells, depth `sense_radius`). A lure field (depth `lure_radius`) is used when a lure is within range.
  - Per non-sated Shade: draw `r = int(100)`. If `r < random_move_pct`, move `1 + int(4)`. Otherwise move to the strictly lowest field value among allowed, unlit neighbours.
- **Scripted thief** (10% random actions), checking in this order:
  1. sell when next to the merchant;
  2. steal from a lone, carrying lighter next to it;
  3. flee lighters within `flee_radius`;
  4. pick up from a cart it stands on;
  5. otherwise path to the merchant's neighbour cells when full, or else to the nearest cart with no lighter within `flee_radius`.
- **Scripted merchant:** on move ticks, stays with 50% probability, otherwise moves `1 + int(4)`.

## Hashes
- **World hash:** `size`; every grid cell row by row; every height cell; the lanterns' `x, y`; the carts' `x, y`; the thief spawn; the merchant spawn.
- **State hash:**
  - `tick`;
  - for each lighter: `x, y, carry, stun, score, tool, charges`;
  - for each lantern: `owner+1, light, oil`;
  - for each cart: `stock`;
  - `len(shades)`, then for each Shade: `x, y, sated`;
  - the thief: `x, y, carry, stun, score`;
  - the merchant: `x, y, offer, price, sales`;
  - then for lures, smokes and pings in turn: the count, then for each `x, y, ttl, owner+1`.

## Measured throughput
`training/scripts/bench_env_v2.py` writes `eval/bench_env_v2.json` with the machine, power state and a CPU-calibration time. Re-run it before setting a training budget; laptop clock speed changes with power state.
