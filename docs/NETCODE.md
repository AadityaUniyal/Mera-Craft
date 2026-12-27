# Netcode: lockstep for 2–4 player rooms

Status: **Phase 7.4.** Two players can share a night from two browsers over WebRTC (`/room/`), and
each screen draws its own Keeper ahead of the network, so a key press shows on the next frame. When
the guest leaves or goes quiet, a bot plays their Keeper and the night goes on; they can come back
mid-night with the same code. The lockstep core (7.1) is unchanged underneath; the network layer and
lobby came in 7.2, prediction in 7.3, changing seats in 7.4.

Code: [`apps/web/lib/net/lockstep.ts`](../apps/web/lib/net/lockstep.ts) (the peer),
[`loopback.ts`](../apps/web/lib/net/loopback.ts) (the simulated network),
[`lockstep.test.ts`](../apps/web/lib/net/lockstep.test.ts) (the tests). Demo: `/lab/lockstep/`.

## How it works

Every browser runs its own copy of sim v2. Only actions travel, never the world.

1. **Input-delay queue.** When a peer runs tick *t*, it samples its player's action and sends it for
   tick *t + delay*. The first `delay` ticks are sent at the start. Default delay: 2 ticks (400 ms at 5 Hz).
2. **The host decides each tick.** It waits until it holds every seated player's input for tick *t*,
   then decides every other unit (Tallow when nobody sits in lighter 1, the Shades, the thief, the
   merchant) with `decideTick`, the same function one-player `/play` uses. It broadcasts the full
   action vector as a frame and steps its sim.
3. **Clients only replay.** A client applies the host's frames in order and never runs a brain. So the
   trained networks run on one machine. Two browsers whose `Math.exp` differ in the last bit cannot
   sample a different Shade action, because only the host samples.
4. **Hash checks.** At tick 0, every 25 ticks and at dawn, each peer broadcasts `sim.stateHash()`
   (FNV-1a over the units, lanterns, carts and timed effects) and compares the hashes it receives with its
   own. On a mismatch it stops and reports the first check tick that differed. The tick-0 check also
   catches a peer built with another seed (a different map). The hash does not cover teams or seats,
   so a peer with a different mode or seating would be caught only once play diverged. Since 7.2
   the guest takes the whole room (seed, mode, seats, delay) from the host's start message, so the
   two cannot disagree.
5. **Seats.** The host accepts an input only from the peer seated in that lighter, only for a tick it
   has not run yet, and only once. A peer cannot drive someone else's lighter through the host.

### Timing

The host can run tick *t* once the slowest player's input for it has arrived: one round trip after
that player ran tick *t − delay*. So **the host never waits while the round trip stays under
delay × 200 ms**, and past that it waits instead of guessing. A client starts its clock when the first
frame arrives, so it trails the host by the one-way latency; its "late frames" counter then measures
jitter only.

Without prediction, felt input latency is the input delay plus up to one tick: 417–617 ms at the
default 2 ticks of 200 ms. Phase 7.3 draws your own Keeper ahead of that
([below](#prediction-and-the-tick-rate-phase-73)); everything else is still shown as confirmed.

Hitstop (the 120 ms pause when the Keeper is caught in one-player `/play`) is not applied in lockstep:
a pause on one peer only would hold the whole room.

## What the tests show (13 tests, simulated network)

| Test | Setup | Result |
|---|---|---|
| Two people match Python | Seeds 21 and 4711, race. The golden Keeper and Tallow actions are sent as two players' inputs; 60 ms latency plus up to 80 ms jitter, delay 2 | Both peers give Python's state hash on every one of the night's ticks; every hash check matches; the host never waits |
| Brains on the host only | Race 21, race 977, co-op 4711: one player plus a spectator, trained Tallow and Shades on the host; 30 ms plus up to 120 ms jitter, delay 3 | Both peers match a one-player `GameSession` fed the same inputs on every tick |
| Changed score | One number changed on the guest after tick 60, 75 or 199 | Both peers report a desync at the next check (75, 100, 200); all earlier checks matched; the night stops |
| Tampered frame | The guest receives "stay" in place of one Keeper move from tick 130 on | Caught at the next check, on both peers |
| Wrong room | The guest is built with another seed | Caught at the tick-0 check |
| Seat enforcement | Each tick the guest also claims the host's seat and re-sends an old tick | Every one refused; both peers still match Python |
| Round trip under budget | 300 ms round trip, no jitter, delay 2 | The host never waits; the guest has no late frames |
| Round trip over budget | 500 ms round trip, delay 2 | The host waits on most ticks; no desync, both peers identical |

To check the fault tests can fail: with the hash comparison disabled, all five fault tests fail.

In the demo, in headless Chrome (built site, 60 ms latency, up to 40 ms jitter), a number changed on the
guest at tick 64 was reported by both copies at the tick-75 check:

![Both copies stopped at tick 75](art/lockstep-desync.jpg)

## Rooms over WebRTC (Phase 7.2)

Code: [`lib/net/room.ts`](../apps/web/lib/net/room.ts) (codes and lobby),
[`trystero.ts`](../apps/web/lib/net/trystero.ts) (the WebRTC link),
[`netSession.ts`](../apps/web/lib/net/netSession.ts) (a room's night for the 3D scene),
[`components/play/RoomGame.tsx`](../apps/web/components/play/RoomGame.tsx) (the screens).

- **Codes.** Five characters from an alphabet without look-alikes (no 0/O, 1/I/L, 5/S): 28^5, about
  17 million codes. A join link (`/room/?code=K7XQM`) fills the code in.
- **Lobby.** The creator is the host. A guest sends `hello`; the host gives it the next free seat and
  broadcasts the seating. A room that is full, already started, or on another protocol version
  refuses with a reason. `start` carries the Room (seed, mode, seats, delay) that every peer builds
  its lockstep peer from. Every message from the network is checked before use; a `start` must
  come from the host it names.
- **Finding each other.** [Trystero](https://github.com/dmotz/trystero) 0.27 (MIT). Its default
  strategy posts WebRTC offers on public Nostr relays. The room code is also the room password, so
  offers are encrypted with a key derived from it and the relays cannot read them. After that the
  connection is direct between browsers and encrypted (DTLS). Public STUN servers (Google,
  Cloudflare) help each browser learn its public address. Identities are throwaway (`identity:
  "none"`): nothing is stored in the browser.
- **What a player reveals.** The other player sees the IP address the connection uses, as in any
  video call. The lobby screen says so before anyone joins.
- **Hidden tabs.** Browsers stop animation frames in a hidden tab, and one frozen peer holds the
  room. A room's night runs on the real clock and is advanced by a timer as well as by frames.
- **Who is who.** The host is amber (lighter 0) and the guest lilac (lighter 1). A person in lighter 1
  is drawn as a second Keeper, never as Tallow or Wick.

### Two real tabs, one night

Headless Chrome on one Windows laptop, two tabs, each a separate player, on the built site over
real WebRTC (`scripts`-style CDP driver, not in the repo). Both tabs pressed arrow keys and E.

| What | Result |
|---|---|
| Time to connect after joining | 8.6 s on the first run (cold relays), about 1.5 s on later runs |
| The night | Both reached dawn (tick 900); **37 of 37 hash checks matched** on both sides; no desync |
| Host waits for inputs | 0 |
| Guest late frames | 42, 1.7 s in total over 180 s |
| Round trip shown in the HUD | 3–10 ms (both tabs on one machine) |
| Inputs travel | In a separate run, the host held Right and the guest held Down for 4 s: each Keeper moved, in the same place on both screens |

![The guest's screen mid-night](art/room-night-guest.jpg)

What this does **not** show: two machines on different networks. One machine means a round trip of a
few milliseconds and no NAT; real latency, NAT failures and mobile networks are untested. The
playtest in 7.4 is the first real test.

## Prediction and the tick rate (Phase 7.3)

Code: [`predict.ts`](../apps/web/lib/net/predict.ts), [`netSession.ts`](../apps/web/lib/net/netSession.ts)
(`lighterView`), tests in [`predict.test.ts`](../apps/web/lib/net/predict.test.ts) and
[`latency.test.ts`](../apps/web/lib/net/latency.test.ts).

**What is predicted.** Only your own Keeper. In the sim, lighters move before anything else in a
step, and a Keeper's move depends only on its own input, its stun counter and the walls. Your screen
already knows your inputs for the next `delay` ticks (it sent them), so it runs those moves forward
from the confirmed state and draws the Keeper there. The prediction is exact unless a Shade catches
the Keeper inside that window (a catch stuns, it does not teleport). Then the confirmed position
differs, and the drawn Keeper walks to it at up to 2 cells per tick rather than jumping. Other
players, Wick, the Shades and every score stay as confirmed by lockstep, so nothing about the
shared state changes and the hash checks are untouched. `?predict=0` turns it off for comparison;
the backquote overlay counts how many predicted ticks had to be corrected.

**How it was measured.** Felt latency is the time from a key press to the first frame where your
own Keeper is drawn 0.05 cells away.

- *Simulated network* (`eval/latency.json`): two room sessions on a fake 60 frames/s clock over the
  simulated network (one-way latency 25/50/100/150 ms, plus up to 20 ms jitter), 40 presses per
  condition at random points of a tick, host and guest. Both rates get the same 400 ms input
  budget: 2 ticks at 5 Hz, 4 ticks at 10 Hz.
- *Real browser* (`eval/latency_browser.json`, [`scripts/felt_probe.mjs`](../scripts/felt_probe.mjs)):
  two headless Chrome tabs on one machine over WebRTC, 5 Hz, timed inside the page through a
  read-only `?debug=1` hook.

| | 5 Hz (200 ms ticks) | 10 Hz (100 ms ticks) |
|---|---|---|
| Felt latency, prediction on (simulated, every condition) | 16.7 ms: the next frame | 16.7 ms: the next frame |
| Felt latency, prediction off (simulated, median by condition) | 467–533 ms (range 417–617) | 450–467 ms (range 417–517) |
| Felt latency, real tabs, prediction on (median / max) | 10–11 ms / 18 ms, 0 corrections | not run |
| Felt latency, real tabs, prediction off (median) | 550–554 ms (n = 10 and 11) | not run |
| Predicted ticks corrected in a night of random walking | 1.0–2.1%, 1 cell each | 3.0–5.7%, 1.6–1.7 cells on average |
| Presses excluded because the Keeper was caught (of 40) | 0–1 | 0–25 |

In real tabs, the in-page timer starts at the key event and stops in the animation-frame callback
that first sees the move. So "under one frame" there means the very next frame was drawn moved.

**Decision: stay at 5 Hz, with prediction on.**

- With prediction, both rates feel the same: the next frame.
- Without prediction, 10 Hz saves only 17–67 ms of median felt latency, because the 400 ms input
  budget dominates either way.
- 10 Hz with the current rules is not the same game. Every rule counts ticks, so the night runs
  twice as fast: Shades close in twice as quickly in real time, which is why so many more presses
  landed while the Keeper was caught. Keeping the game's speed at 10 Hz would mean halving every
  per-tick rate in the spec, regenerating the golden files, and retraining Tallow and the Shades,
  which were trained and evaluated at 5 Hz.
- 10 Hz also needs about three times as many corrections, with longer ones (a 4-tick window
  instead of 2), and twice the messages per second.

What this does **not** show: felt latency across real networks (the browser runs were on one
machine), or how a correction looks to a player. A 1-cell correction is a visible step back, and
the 7.4 playtest is where to ask whether people notice it.

## Seats that change mid-night (Phase 7.4)

Code: [`lockstep.ts`](../apps/web/lib/net/lockstep.ts) (`release`, `seat`, the `log` and `seat`
messages), [`room.ts`](../apps/web/lib/net/room.ts) (`join`), tests in
[`seats.test.ts`](../apps/web/lib/net/seats.test.ts). Wire protocol 2.

**Leaving.** The host releases a guest's seat when the room reports them gone, or when their input
for the current tick is 5 s late (`DEFAULT_DROP_AFTER_MS`). From then on the host decides that
lighter like any other unit, with the brain it has in one-player `/play`: Tallow's trained brain in
a race, scripted Wick in co-op. Inputs the guest had already sent are still used, so the bot starts
at most `delay` ticks after the release. The host broadcasts a `seat` message. A dropped guest who is
still connected sees that a bot has their Keeper, keeps watching the same night, and can press
"Take it back".

**Joining mid-night.** A `hello` during the night gets a seat if one is free. The host replies with
`join` (the room and the tick `at` the player takes over), then the night so far as `log` messages
(50 frames each), then the `seat` message. The joiner replays the log at once. It sends its hash at
every check tick it passes, so the host checks the replay rather than trusting it. Then it starts its
clock like any guest. `at` is the host's tick + `delay` + 10, two seconds at 5 Hz, which covers the
messages and the replay. If the joiner is later than that, the host waits for it rather than guess.
A reload, a reconnect and "Take it back" all take this path.

**What the tests show** (simulated network, 60 ms ± 20 ms one way):
- *Leave:* the host never waited after the guest left. The brain took over within `delay` ticks
  and played every tick to dawn. The host's dawn hash equals the one-player rules fed the guest's
  inputs up to the takeover tick and the brain after it.
- *Silent guest:* the host waited 5 s (to within a frame), dropped the seat, and told the guest. The
  dropped guest finished the night in step, with every hash check matched to tick 900.
- *Join at tick 420:* the joiner replayed 420 ticks, and the host matched its hashes from tick 0 to
  dawn (37 checks). From tick 432 on, lighter 1 did exactly what the joiner chose. The host never
  waited for it.
- *Lobby:* a third browser is refused while both seats are taken, and seated with the right `at`
  after one leaves. After dawn, joining is refused.

**Real tabs, one run** (`eval/seats_browser.json`, [`scripts/seats_probe.mjs`](../scripts/seats_probe.mjs);
three headless Chrome tabs on one machine, race, trained brains):

| What happened | Result |
|---|---|
| Guest closes their tab at tick 20 | Not reported as a leave within 5 s; the timeout dropped the seat after 5.6 s and Tallow played on |
| Same guest opens a new tab and joins with the code | Connected and caught up in 2.7 s, at the host's tick (56); played from tick 67; their moves showed on the host's screen, in the same cell on both |
| That tab hangs for 8 s | Dropped after 5.6 s; on waking it showed "a bot is playing your Keeper"; "Take it back" had it playing again 11.0 s after the hang began |
| Dawn | Tick 900 on both, 31 hash checks matched on the joiner, no desync, 0 messages refused |

What this does **not** show: a host leaving (the night stops for the guest), real networks between
machines, or what players think of a bot taking over. That is the playtest's job
([`PLAYTEST.md`](PLAYTEST.md#rooms-playtest-phase-74)).

## Limits

- The 7.1 tests use a simulated network: fixed latency plus uniform jitter, reliable and in order.
  The 7.2 check used real WebRTC, but on one machine.
- **Two players, not four.** `/play`'s district has two lighters, and Tallow and the Shades were
  trained with two. Seating four people needs a sim with more lighters, which puts the trained
  brains on states they never saw. That is a design decision for later, not a tweak.
- No TURN server: two players both behind strict NATs may fail to connect (the screen says so).
- No touch controls in rooms yet; rooms need a keyboard.
- Public relays can be down or refuse messages. One of the default relays refused Trystero's
  messages in every run; the others carried the handshake.
- Prediction covers your own Keeper only. The other player's Keeper, Wick and the Shades are still
  drawn as confirmed, so they lag by the input delay plus the one-way latency.
- No recovery yet. After a desync the room stops; resending the host's state is future work.
- The host cannot leave. Its browser decides every tick and runs the Shades, so if it goes the
  night stops for the guest (and carries on if it reconnects). Moving the host to the guest would
  need the guest to rebuild the Shades' random stream and the scripted cast's state; not done.
- A closed tab is usually noticed through the 5 s timeout, not straight away. So for 5 s the host
  waits, and the screen says so.
- The hash is 32-bit, so a desync is missed at one check with probability about 1 in 4 billion.
- The host is trusted. It decides every AI action, so a modified host can cheat. That is acceptable
  for rooms of friends and is not defended against.
