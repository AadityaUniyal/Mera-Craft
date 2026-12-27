"use client";

/**
 * Rooms for two players (Phase 7.2): create or join with a code, a lobby, then one night in
 * lockstep over WebRTC (lib/net). The host runs the trained Shades and sends every tick's
 * actions; the guest replays them. Press ` (backquote) for the lockstep overlay.
 *
 * Phase 7.4: when the guest leaves or goes quiet, the host's night goes on with the guest's
 * Keeper played by the same brain as in one-player /play (Tallow in a race, Wick in co-op), and a
 * guest can come back mid-night with the same code (or "Take it back" after being dropped).
 */

import dynamic from "next/dynamic";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { SCRIPTED_BRAIN, SCRIPTED_SHADES, netBrain, netShadeBrain, type AgentBrain } from "@/lib/game/agents";
import { lanternTally } from "@/lib/game/feel";
import { bindKeyboard } from "@/lib/game/input";
import { loadShippedNet, type ShippedNet } from "@/lib/game/loadBrain";
import { randomTrainSeed, type Mode } from "@/lib/game/session";
import { lockstepTransport, GuestLobby, HostLobby, newRoomCode, normalizeCode, type Refusal } from "@/lib/net/room";
import { DEFAULT_DROP_AFTER_MS, type SeatChange, type Transport } from "@/lib/net/lockstep";
import { NetSession } from "@/lib/net/netSession";
import type { OpenRoom } from "@/lib/net/trystero";
import { SPEC } from "@/lib/sim2/sim";
import LockstepOverlay from "../net/LockstepOverlay";

const MarketScene = dynamic(() => import("./MarketScene"), {
  ssr: false,
  loading: () => <div className="h-full w-full bg-night" aria-hidden />,
});

type Stage = "choose" | "connecting" | "lobby" | "night" | "failed";

const REFUSAL: Record<Refusal, string> = {
  full: "That room already has two players.",
  started: "That room's night has already started.",
  version: "That room runs a different version of the game. Both of you should reload the page.",
};
const ROOM_ERROR: Record<string, string> = {
  "room-full": "That room already has two players.",
  "relay-failed": "Could not reach the public relays used to find the other player. Check your connection and try again.",
  "peer-connect-failed": "Found the other player but could not connect directly (a strict network or firewall). Try another network.",
  "handshake-failed": "Found the other player but the connection handshake failed. Try again.",
  "decrypt-failed": "Someone in that room used a different code.",
};

/** Who plays the guest's Keeper when nobody does: the brain lighter 1 has in one-player /play. */
const botName = (mode: Mode, brain: AgentBrain | null) => (mode === "coop" ? "Wick (scripted)" : brain?.learned ? "Tallow" : "a scripted bot");
const TOAST_MS = 6000;

const cryptoRand = () => crypto.getRandomValues(new Uint32Array(1))[0] / 2 ** 32;
const clockText = (tick: number) => {
  const s = Math.ceil(Math.max(0, SPEC.ticks_per_night - tick) / SPEC.tick_hz);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};

export default function RoomGame() {
  const [stage, setStage] = useState<Stage>("choose");
  const [code, setCode] = useState("");
  const [typed, setTyped] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [isHost, setIsHost] = useState(false);
  const [mode, setMode] = useState<Mode>("race");
  const [players, setPlayers] = useState(1);
  const [session, setSession] = useState<NetSession | null>(null);
  // Bumped for every new session (a rejoin), so the scene starts afresh for it.
  const [sessionNo, setSessionNo] = useState(0);
  const [shades, setShades] = useState<ShippedNet | null | undefined>(undefined);
  // Tallow's trained brain: the host's bot for the guest's Keeper in a race.
  const [tallow, setTallow] = useState<ShippedNet | null | undefined>(undefined);
  const [toasts, setToasts] = useState<{ id: number; text: string }[]>([]);
  const toastId = useRef(0);
  const botRef = useRef<AgentBrain | null>(null);
  const [overlay, setOverlay] = useState(false);
  const [rtt, setRtt] = useState<number | null>(null);
  const [otherLeft, setOtherLeft] = useState(false);
  const [, setFrame] = useState(0);
  const roomRef = useRef<OpenRoom | null>(null);
  const hostRef = useRef<HostLobby | null>(null);
  const guestRef = useRef<GuestLobby | null>(null);
  const lsRef = useRef<Transport | null>(null);
  const startedRef = useRef<GuestLobby["started"]>(null);
  // ?predict=0 turns off drawing your own Keeper ahead of the network (for comparison).
  const predictRef = useRef(true);

  // A join link (/room/?code=K7XQM) fills the code in.
  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    const c = normalizeCode(q.get("code") ?? "");
    if (c) setTyped(c);
    predictRef.current = q.get("predict") !== "0";
  }, []);

  useEffect(
    () => () => {
      void roomRef.current?.leave();
    },
    [],
  );

  const fail = useCallback((msg: string) => {
    setError(msg);
    setStage("failed");
    void roomRef.current?.leave();
    roomRef.current = null;
  }, []);

  const toast = useCallback((text: string) => {
    const id = ++toastId.current;
    setToasts((t) => [...t, { id, text }]);
    window.setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), TOAST_MS);
  }, []);

  const begin = useCallback(
    (s: NetSession) => {
      setSession((old) => {
        old?.close();
        return s;
      });
      setSessionNo((n) => n + 1);
      setStage("night");
      s.onSeat = (c: SeatChange) => {
        const tick = s.sim.tick;
        const name = botName(s.mode, botRef.current);
        if (s.peer.isHost) {
          if (c.peer === null)
            toast(
              c.why === "timeout"
                ? `Nothing from the other player for ${DEFAULT_DROP_AFTER_MS / 1000} s. ${name} plays the lilac Keeper for now.`
                : `The other player left. ${name} plays the lilac Keeper until they come back with the room code.`,
            );
          else toast(`The other player is back. The lilac Keeper is theirs again in ${Math.max(0, Math.ceil((c.at - tick) / SPEC.tick_hz))} s.`);
        } else if (c.slot !== s.peer.slot && c.peer === null) toast(`The other player left. A bot plays their Keeper.`);
      };
      s.start();
    },
    [toast],
  );

  const open = useCallback(
    async (roomCode: string, host: boolean) => {
      setCode(roomCode);
      setIsHost(host);
      setError(null);
      setStage("connecting");
      try {
        const { openRoom } = await import("@/lib/net/trystero");
        const room = await openRoom(roomCode);
        roomRef.current = room;
        lsRef.current = lockstepTransport(room.link);
        room.onError((c) => fail(ROOM_ERROR[c] ?? `Connection problem (${c}).`));
        // Only the guest stops: without the host there is nobody to decide the ticks. The host's
        // night goes on (the lobby hands the seat to the bot).
        if (!host) room.link.onLeave(() => setOtherLeft(true));
        if (host) {
          const lobby = new HostLobby(room.link);
          hostRef.current = lobby;
          lobby.onChange = () => setPlayers(lobby.players);
          setStage("lobby");
          // The host also loads the trained Shades: only the host runs them.
          loadShippedNet("shades").then(setShades, () => setShades(null));
          loadShippedNet("tallow").then(setTallow, () => setTallow(null));
        } else {
          const lobby = new GuestLobby(room.link);
          guestRef.current = lobby;
          lobby.onChange = () => {
            if (lobby.refused) return fail(REFUSAL[lobby.refused]);
            if (lobby.hostLeft && !lobby.started) return fail("The host closed the room.");
            setMode(lobby.mode);
            setPlayers(Object.keys(lobby.seats).length);
            if (lobby.host) setStage((s) => (s === "connecting" ? "lobby" : s));
            // A start, or a join mid-night (also after a reconnect or "Take it back"): a new copy
            // of the night each time, replayed from the host's log when it is under way.
            const st = lobby.started;
            if (st && lsRef.current && st !== startedRef.current) {
              startedRef.current = st;
              setOtherLeft(false);
              begin(new NetSession(st.room, lsRef.current, { predict: predictRef.current, joinAt: st.at }));
            }
          };
          room.onPeerJoin(() => lobby.hello());
          lobby.hello();
        }
      } catch (e) {
        fail(`Could not open the room: ${e instanceof Error ? e.message : String(e)}`);
      }
    },
    [begin, fail],
  );

  const startNight = () => {
    const lobby = hostRef.current;
    if (!lobby || !lsRef.current || shades === undefined || tallow === undefined) return;
    lobby.setMode(mode);
    const seed = randomTrainSeed();
    const shadeBrain = shades ? netShadeBrain(shades.entry, shades.net, seed, "Shades") : SCRIPTED_SHADES;
    const brain = mode === "race" && tallow ? netBrain(tallow.entry, tallow.net, "Tallow") : SCRIPTED_BRAIN;
    botRef.current = brain;
    const room = lobby.start(seed, { lighter1: "person", shades: shadeBrain.id });
    const s = new NetSession(room, lsRef.current, { brain, shadeBrain, predict: predictRef.current });
    lobby.attach(s.peer);
    begin(s);
  };

  // ?debug=1 lets a test script read (never change) where this screen draws its own Keeper.
  useEffect(() => {
    if (!session || new URLSearchParams(window.location.search).get("debug") !== "1") return;
    const w = window as unknown as { __lanternfall?: unknown };
    w.__lanternfall = {
      slot: session.peer.slot,
      tick: () => session.sim.tick,
      drawn: () => {
        const v = session.lighterView(session.peer.slot);
        return { x: v.prev.x + (v.cur.x - v.prev.x) * v.alpha, y: v.prev.y + (v.cur.y - v.prev.y) * v.alpha };
      },
      stunned: () => session.sim.lighters[session.peer.slot].stun > 0,
      prediction: () => ({ ...session.prediction }),
      stats: () => ({ ...session.peer.stats }),
      lighter: (i: number) => ({ x: session.sim.lighters[i].x, y: session.sim.lighters[i].y }),
      seats: () => ({ joinAt: session.peer.joinAt, playing: session.peer.playing, dropped: session.peer.dropped, bot: [...session.botSeats] }),
    };
    return () => {
      delete w.__lanternfall;
    };
  }, [session]);

  // During the night: keys, a timer that keeps a hidden tab in step, the HUD refresh and pings.
  useEffect(() => {
    if (!session) return;
    const unbind = bindKeyboard(session, () => {});
    const toggle = (e: KeyboardEvent) => {
      if (e.code === "Backquote") setOverlay((o) => !o);
    };
    window.addEventListener("keydown", toggle);
    const pump = window.setInterval(() => session.pump(), 50);
    const hud = window.setInterval(() => setFrame((f) => f + 1), 250);
    const ping = window.setInterval(() => {
      // The other player's id changes when they come back in a new page.
      const seated = session.peer.isHost ? [...session.peer.seated.values()] : Object.keys(session.peer.room.seats);
      const other = seated.find((p) => p !== session.peer.id);
      if (other && roomRef.current) roomRef.current.ping(other).then(setRtt, () => setRtt(null));
      else setRtt(null);
    }, 2000);
    return () => {
      unbind();
      window.removeEventListener("keydown", toggle);
      window.clearInterval(pump);
      window.clearInterval(hud);
      window.clearInterval(ping);
    };
  }, [session]);

  const inviteLink = typeof window === "undefined" ? "" : `${window.location.origin}/room/?code=${code}`;

  if (stage === "night" && session) {
    const sc = session.scores();
    const t = lanternTally(session.sim.lanterns, session.sim.lighters[Math.max(0, session.peer.slot)].team);
    const me = session.sim.lighters[Math.max(0, session.peer.slot)];
    const waiting = session.peer.overdueMs > 1000 && !session.done;
    const joiningIn = !session.peer.dropped && session.peer.slot >= 0 && session.sim.tick < session.peer.joinAt ? Math.ceil((session.peer.joinAt - session.sim.tick) / SPEC.tick_hz) : 0;
    const lilacBot = session.peer.isHost && session.botSeats.has(1) && !session.done;
    return (
      <div className="relative h-[100dvh] w-full select-none overflow-hidden bg-night text-paleeye">
        <div className="absolute inset-0">
          <MarketScene key={sessionNo} session={session} quality="high" />
        </div>
        <div className="pointer-events-none absolute inset-x-0 top-0 flex flex-wrap items-start justify-between gap-3 p-4">
          <div className="rounded-2xl bg-ink/70 px-4 py-2 backdrop-blur">
            <div className="text-xs uppercase tracking-widest text-paleeye/60">Until dawn</div>
            <div className="font-display text-3xl tabular-nums">{clockText(session.sim.tick)}</div>
            <div className="mt-1 text-xs tabular-nums text-paleeye/70">
              {t.mine} {session.mode === "coop" ? "lit" : "yours"}
              {session.mode === "race" && ` · ${t.rival} theirs`} · {t.dark} dark
            </div>
          </div>
          <div className="flex gap-3">
            <div className="rounded-2xl bg-ink/70 px-4 py-2 text-center backdrop-blur">
              <div className="text-xs uppercase tracking-widest text-ember">{session.mode === "coop" ? "Team" : "You"}</div>
              <div className="font-display text-3xl tabular-nums text-ember">{sc.mine}</div>
            </div>
            {sc.rival !== null && (
              <div className="rounded-2xl bg-ink/70 px-4 py-2 text-center backdrop-blur">
                <div className="text-xs uppercase tracking-widest" style={{ color: "#C58CFF" }}>
                  Rival
                </div>
                <div className="font-display text-3xl tabular-nums" style={{ color: "#C58CFF" }}>
                  {sc.rival}
                </div>
              </div>
            )}
          </div>
          <div className="rounded-full border border-paleeye/20 bg-ink/70 px-3 py-1 text-[11px] uppercase tracking-widest text-paleeye/80">
            Room {code} · you are {session.peer.slot === 0 ? "amber" : "lilac"} · {rtt === null ? "…" : `${Math.round(rtt)} ms`}
          </div>
        </div>
        <div className="pointer-events-none absolute inset-x-0 bottom-0 flex flex-col items-center gap-2 p-4">
          <div aria-live="polite" className="flex flex-col items-center gap-2">
            {toasts.map((t) => (
              <div key={t.id} className="max-w-md rounded-2xl bg-ink/85 px-4 py-2 text-center text-sm">
                {t.text}
              </div>
            ))}
          </div>
          {waiting && (
            <div className="rounded-full bg-ink/80 px-4 py-2 text-sm">
              Waiting for the other player… {session.peer.isHost && `a bot takes over after ${DEFAULT_DROP_AFTER_MS / 1000} s`}
            </div>
          )}
          {joiningIn > 0 && (
            <div className="rounded-full bg-ink/80 px-4 py-2 text-sm">Caught up with the night. Your Keeper is yours in {joiningIn} s.</div>
          )}
          {lilacBot && <div className="rounded-full bg-ink/80 px-4 py-2 text-sm">{botName(session.mode, botRef.current)} is playing the lilac Keeper.</div>}
          {session.peer.dropped && !session.done && (
            <div className="pointer-events-auto flex items-center gap-3 rounded-2xl bg-ink/90 px-4 py-2 text-sm">
              <span>Your moves stopped reaching the host, so a bot is playing your Keeper.</span>
              <button onClick={() => guestRef.current?.hello()} className="rounded-full bg-ember px-3 py-1 font-semibold text-ink">
                Take it back
              </button>
            </div>
          )}
          <div className="flex items-center gap-2 rounded-full bg-ink/70 px-4 py-2 text-sm">
            <span className="text-paleeye/70">Embers</span>
            {Array.from({ length: SPEC.max_carry }, (_, i) => (
              <span key={i} className={`inline-block h-3 w-3 rounded-full ${i < me.carry ? "bg-ember" : "bg-paleeye/20"}`} />
            ))}
            {me.stun > 0 && <span className="ml-2 text-kiln">Caught by a Shade</span>}
            <span className="ml-3 text-paleeye/50">` for netcode details</span>
          </div>
        </div>
        {overlay && (
          <div className="absolute bottom-20 left-4 w-80">
            <LockstepOverlay
              name="This browser"
              peer={session.peer}
              prediction={{ on: session.predict, checked: session.prediction.checked, wrong: session.prediction.wrong }}
            />
          </div>
        )}
        {(session.done || session.peer.desync || (otherLeft && !session.done)) && (
          <div className="absolute inset-0 flex items-center justify-center bg-ink/70 p-4">
            <div className="w-full max-w-sm rounded-3xl border border-paleeye/15 bg-night p-6 text-center">
              <h2 className="font-display text-3xl">
                {session.peer.desync ? "The night fell out of step" : session.done ? "Dawn" : "The host left"}
              </h2>
              <p className="mt-3 text-sm text-paleeye/80">
                {session.peer.desync
                  ? `Your copies of the night differed at tick ${session.peer.desync.tick}, so it stopped. This is a bug; please tell us.`
                  : session.done
                    ? sc.rival === null
                      ? `Together you scored ${sc.mine}.`
                      : sc.mine === sc.rival
                        ? `A draw, ${sc.mine} each.`
                        : `${sc.mine > sc.rival ? "You win" : "Your rival wins"}, ${Math.max(sc.mine, sc.rival)} to ${Math.min(sc.mine, sc.rival)}.`
                    : "The host's browser decides every tick, so the night is paused. If it reconnects, you carry on where you are."}
              </p>
              {session.done && !session.peer.desync && (
                <p className="mt-2 text-xs text-paleeye/60">
                  {session.peer.stats.checksOk} hash checks matched with the other browser.
                </p>
              )}
              <button onClick={() => window.location.assign("/room/")} className="mt-5 rounded-full bg-ember px-5 py-2 font-semibold text-ink">
                New room
              </button>
            </div>
          </div>
        )}
      </div>
    );
  }

  return (
    <main className="flex min-h-[100dvh] items-center justify-center bg-ink/80 p-4 text-paleeye">
      <div className="w-full max-w-md rounded-3xl border border-paleeye/15 bg-night p-6 shadow-2xl">
        <Link href="/play/" className="text-sm text-paleeye/60 hover:text-ember">
          ← Play alone
        </Link>
        <h1 className="mt-3 font-display text-4xl lowercase">play with a friend</h1>

        {stage === "choose" && (
          <>
            <p className="mt-2 text-sm text-paleeye/70">
              Two players on one night of Canal Walk, each in their own browser. The trained Shades hunt you both.
            </p>
            <button onClick={() => void open(newRoomCode(cryptoRand), true)} className="mt-5 w-full rounded-full bg-ember py-3 font-semibold text-ink hover:brightness-110">
              Create a room
            </button>
            <form
              className="mt-4 flex gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                const c = normalizeCode(typed);
                if (c) void open(c, false);
                else setError("A room code is five letters and digits, like K7XQM.");
              }}
            >
              <label className="sr-only" htmlFor="room-code">
                Room code
              </label>
              <input
                id="room-code"
                value={typed}
                onChange={(e) => setTyped(e.target.value)}
                placeholder="Room code"
                autoComplete="off"
                spellCheck={false}
                className="w-full rounded-full border border-paleeye/20 bg-ink px-4 py-2 font-mono uppercase tracking-widest"
              />
              <button type="submit" className="rounded-full border border-ember px-5 py-2 text-ember">
                Join
              </button>
            </form>
            {error && <p className="mt-3 text-sm text-kiln">{error}</p>}
            <p className="mt-5 text-xs text-paleeye/60">
              Joining connects your browser directly to the other player&apos;s. Like any video call, that shows them your IP
              address. To find each other, both browsers post an encrypted connection offer on public Nostr relays; the room
              code is the key, so the relays cannot read it. Nothing about you is stored.
            </p>
          </>
        )}

        {stage === "connecting" && <p className="mt-4 text-sm text-paleeye/80" aria-live="polite">Opening room {code}…</p>}

        {stage === "lobby" && (
          <div aria-live="polite">
            <div className="mt-4 rounded-2xl border border-paleeye/15 p-4 text-center">
              <div className="text-xs uppercase tracking-widest text-paleeye/60">Room code</div>
              <div className="mt-1 font-mono text-4xl tracking-[0.3em] text-ember">{code}</div>
              {isHost && (
                <button onClick={() => void navigator.clipboard?.writeText(inviteLink)} className="mt-2 text-xs text-paleeye/70 underline underline-offset-4 hover:text-ember">
                  Copy invite link
                </button>
              )}
            </div>
            <p className="mt-4 text-sm">
              {players < 2 ? "Waiting for the other player to join…" : "Both players are here."}{" "}
              <span className="text-paleeye/60">({players} of 2)</span>
            </p>
            <fieldset className="mt-4" disabled={!isHost}>
              <legend className="text-xs uppercase tracking-widest text-paleeye/60">Mode {isHost ? "" : "(the host chooses)"}</legend>
              <div className="mt-2 grid grid-cols-2 gap-2">
                {(
                  [
                    ["race", "Race", "Most lit lanterns at dawn wins."],
                    ["coop", "Lamplighters", "One shared score against the Shades."],
                  ] as const
                ).map(([m, title, desc]) => (
                  <button
                    key={m}
                    onClick={() => {
                      setMode(m);
                      hostRef.current?.setMode(m);
                    }}
                    className={`rounded-2xl border p-3 text-left ${mode === m ? "border-ember bg-ember/10" : "border-paleeye/15"}`}
                  >
                    <div className="font-semibold">{title}</div>
                    <div className="mt-1 text-xs text-paleeye/70">{desc}</div>
                  </button>
                ))}
              </div>
            </fieldset>
            {isHost ? (
              <>
                <p className="mt-3 text-xs text-paleeye/60">
                  {shades === undefined && "Loading the Shades' trained brain…"}
                  {shades && "The Shades' trained brain is loaded and runs in this browser only."}
                  {shades === null && "The Shades' trained brain did not load, so this night uses the scripted Shades."}{" "}
                  {mode === "race" &&
                    (tallow === undefined
                      ? ""
                      : tallow
                        ? "If your friend leaves, Tallow's trained brain plays their Keeper until they come back."
                        : "If your friend leaves, a scripted bot plays their Keeper until they come back.")}
                  {mode === "coop" && "If your friend leaves, scripted Wick plays their Keeper until they come back."}
                </p>
                <button
                  disabled={players < 2 || shades === undefined || tallow === undefined}
                  onClick={startNight}
                  className="mt-4 w-full rounded-full bg-ember py-3 font-semibold text-ink hover:brightness-110 disabled:opacity-50"
                >
                  Start the night
                </button>
              </>
            ) : (
              <p className="mt-4 text-sm text-paleeye/70">The host starts the night.</p>
            )}
          </div>
        )}

        {stage === "failed" && (
          <>
            <p className="mt-4 text-sm text-kiln">{error}</p>
            <button onClick={() => window.location.assign("/room/")} className="mt-4 rounded-full border border-paleeye/30 px-5 py-2">
              Try again
            </button>
          </>
        )}
      </div>
    </main>
  );
}
