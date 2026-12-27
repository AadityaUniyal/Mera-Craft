# Playtest guide (Week 2 grey-box)

Thanks for testing. One session takes about 15 minutes.

## Before you start

- Desktop browser (Chrome, Firefox, Edge or Safari) or a phone in portrait.
- Open the play link you were sent, or `/play` on the site.
- Decide on data sharing (see [DATA.md](DATA.md)). It is fine to leave it off.
  **If you have been asked to join the blind evaluation in Week 7, leave it off**,
  so the models are never tested on someone they learned from.

## What to do

1. Play **Race the Moth** once on *Today's market*.
2. Play **Lamplighters** (co-op) once on the same map.
3. Play one more night in whichever mode you liked more.

Controls: WASD or arrow keys to move, E or Space to interact, Esc to pause.
On a phone: the arrow pad and the E button.

## What to tell us afterwards

Write down short answers, or say them on a call:

1. In the first 30 seconds, did you understand what to do? What confused you?
2. Did the controls ever do something you didn't expect?
3. Race: did Tallow feel too easy, fair or too hard? Co-op: did Wick help, get in the way, or neither?
4. Did the Shades feel fair?
5. Any slowdowns, visual glitches or errors? Include your device and browser.
6. Your scores at dawn (shown on the end card with the seed).

## Notes for the organiser

- The AI in this build is the **scripted baseline**, labelled as such in the HUD. Don't describe it as trained.
- Record each tester's answers with a tester number, not a name.
- Keep a separate list of who opted in to sharing, so they can be excluded from the Week 7 blind test pool.

---

# Rooms playtest (Phase 7.4)

Two people play one night together in `/room/`, each on their own computer, ideally on different
networks (two homes, or one on a phone hotspot). About 20 minutes per pair. Rooms seat two, so a group
of four plays as two pairs.

## Consent: read this to each tester before you start

- You will play two or three nights with a friend and answer a few questions. It is voluntary; you
  can stop at any time and ask for your answers to be deleted.
- Joining a room connects your browser directly to your partner's. Like a video call, that shows
  each of you the other's IP address. The connection offer travels encrypted through public Nostr
  relays; the room code is the key.
- Nothing is recorded by the game in rooms: no run upload, no analytics. The only record is the
  organiser's written notes, filed under a tester number, never a name.
- Testers should be adults, or have a parent's or guardian's permission.

Write down "consent given" next to each tester number. If someone says no, they don't play.

## What to do

1. One person opens `/room/`, presses **Create a room** and sends the invite link. The other opens it
   and presses **Join**. Note how long it took to connect, or what error it showed.
2. Play one **Race** night to dawn.
3. Play one **Lamplighters** (co-op) night. About a minute in, the guest **closes their tab**, waits
   20 seconds, opens the invite link again and presses **Join**.
4. Optional: a third night in whichever mode you liked more.

Press ` (backquote) at any time to see the netcode overlay (hash checks, waits, prediction).

## What to ask afterwards

1. Did connecting work first time? If not, what did the screen say? (Device, browser, network type.)
2. When you pressed a key, did your Keeper respond straight away? Did it ever jump back a step?
3. Did the other player's Keeper or the Shades ever stutter or freeze? When?
4. Host: when your friend left, was it clear what happened, and who played their Keeper? Did the
   bot play sensibly?
5. Guest: when you came back, was it clear when your Keeper was yours again? How long did it feel?
6. Did either screen ever say "The night fell out of step"? (If so, write down the tick it shows.
   That is a bug.)
7. Scores at dawn, from both screens. They must match.

## Notes for the organiser

- Record answers by tester number and pair number. Keep the consent list separate from the notes.
- Write the results below as they are, including failures to connect. Do not tidy them up.
- The Shades and Tallow are trained brains; Wick is scripted. Say so if asked.

## Results

*Not run yet.* Add one block per pair: date, the two networks (for example "home Wi-Fi / phone
hotspot"), browsers, whether they connected, the answers to the seven questions, and the dawn scores.
