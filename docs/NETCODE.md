# Netcode: lockstep for 2–4 player rooms

Status: **Phase 7.2.** Two players can share a night from two browsers over WebRTC (`/room/`).
The lockstep core (7.1) is unchanged underneath; the network layer and lobby were added in 7.2.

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
   so a peer with a different mode or seating is caught only once play diverges; 7.2 will send the
   room from the host so that cannot happen.
5. **Seats.** The host accepts an input only from the peer seated in that lighter, only for a tick it
   has not run yet, and only once. A peer cannot drive someone else's lighter through the host.

### Timing

The host can run tick *t* once the slowest player's input for it has arrived: one round trip after
that player ran tick *t − delay*. So **the host never waits while the round trip stays under
delay × 200 ms**, and past that it waits instead of guessing. A client starts its clock when the first
frame arrives, so it trails the host by the one-way latency; its "late frames" counter then measures
jitter only.

Felt input latency is about delay × 200 ms for the host (400 ms by default), plus the one-way latency
for a client. That is long; Phase 7.3 measures it at 5 Hz against 10 Hz and adds local prediction.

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
- No recovery yet. After a desync the room stops; resending the host's state is future work.
- A player who stops sending inputs stalls the room. Phase 7.4 hands their lighter to a bot.
- The hash is 32-bit, so a desync is missed at one check with probability about 1 in 4 billion.
- The host is trusted. It decides every AI action, so a modified host can cheat. That is acceptable
  for rooms of friends and is not defended against.
