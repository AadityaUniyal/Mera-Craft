"use client";

import dynamic from "next/dynamic";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { bindKeyboard } from "@/lib/game/input";
import { MANIFEST_BRAINS, SCRIPTED_BRAIN, SCRIPTED_SHADES, netShadeBrain, type AgentBrain } from "@/lib/game/agents";
import { loadShippedBrain, loadShippedNet, type ShippedNet } from "@/lib/game/loadBrain";
import { GameSession, dailySeed, randomTrainSeed, type Mode } from "@/lib/game/session";
import { getConsent, RUNS_ENDPOINT, setConsent, uploadRun, type UploadStatus } from "@/lib/runs/consent";
import { SPEC } from "@/lib/sim2/sim";
import { TOOL_COLOR } from "@/lib/game/palette";
import { DAWN_PANEL_DELAY_MS, QUALITY_KEY, lanternTally, readQuality, type Quality } from "@/lib/game/feel";

const MarketScene = dynamic(() => import("./MarketScene"), {
  ssr: false,
  loading: () => <div className="h-full w-full bg-night" aria-hidden />,
});

// "sunrise": the night is over and the camera is moving; the dawn card follows after DAWN_PANEL_DELAY_MS.
type Phase = "menu" | "playing" | "paused" | "sunrise" | "dawn";
type MapChoice = "daily" | "random" | "url";

interface Hud {
  ticksLeft: number;
  carry: number;
  human: number;
  agent: number;
  stunned: boolean;
  tick: number;
  tool: number;
  charges: number;
  offer: number;
  price: number;
  nearFence: boolean;
  lit: number;
  rivalLit: number;
  dark: number;
}

function readStoredQuality(): Quality {
  try {
    return readQuality(window.localStorage);
  } catch {
    return "high"; // storage blocked (private mode, sandboxed frame)
  }
}

function QualityToggle({ quality, onChange }: { quality: Quality; onChange: (q: Quality) => void }) {
  return (
    <div className="flex items-center justify-center gap-2 text-xs">
      <span className="uppercase tracking-widest text-paleeye/60">Graphics</span>
      {(["high", "low"] as const).map((q) => (
        <button
          key={q}
          onClick={() => onChange(q)}
          aria-pressed={quality === q}
          className={`rounded-full border px-3 py-1 ${quality === q ? "border-ember text-ember" : "border-paleeye/20"}`}
        >
          {q === "high" ? "High" : "Low (faster)"}
        </button>
      ))}
    </div>
  );
}

const TOOL_NAME = SPEC.tools.names.map((n) => n[0].toUpperCase() + n.slice(1));
const TOOL_HELP = ["", "feed a lantern up to 2 cells away", "lure Shades to this spot", "hide in a smoke cloud", "stop a lantern fading"];

const AGENT_NAME: Record<Mode, string> = { race: "Tallow", coop: "Wick" };
const TALLOW_ENTRY = MANIFEST_BRAINS.find((b) => b.character === "tallow");

type BrainState = { status: "loading" } | { status: "ready"; brain: AgentBrain } | { status: "failed"; error: string };
type NetState = { status: "loading" } | { status: "ready"; shipped: ShippedNet } | { status: "failed"; error: string };

function shadeBadge(session: GameSession, shades: NetState): { text: string; title: string } {
  const e = shades.status === "ready" ? shades.shipped.entry : null;
  if (session.shadeBrain.learned && e?.test.shade_reward && e.test.scripted_shade_reward) {
    const r = e.test.shade_reward;
    const b = e.test.scripted_shade_reward;
    return {
      text: "Shades: trained team brain",
      title: `${e.id}, the median run of the better critic. On ${e.test.nights} test nights per Keeper group it scored ${r.train.toFixed(2)} / ${r.heldout.toFixed(2)} Shade reward a night (train / held-out Keepers) against ${b.train.toFixed(2)} / ${b.heldout.toFixed(2)} for the hand-written Shades; see /lab.`,
    };
  }
  if (shades.status === "failed") return { text: "Shades: scripted · trained brain failed to load", title: shades.error };
  return { text: "Shades: scripted", title: "The Shades in this night are the hand-written baseline." };
}

function brainBadge(session: GameSession, tallow: BrainState): { text: string; title: string } {
  const name = AGENT_NAME[session.mode];
  if (session.brain.learned && TALLOW_ENTRY?.test.win_rate !== undefined) {
    const pct = Math.round(TALLOW_ENTRY.test.win_rate * 100);
    return {
      text: `${name}: trained brain (BC + PPO)`,
      title: `${TALLOW_ENTRY.id}, the median of 5 training runs. It beat a scripted Keeper on ${pct}% of ${TALLOW_ENTRY.test.nights.toLocaleString("en")} test nights; see /lab.`,
    };
  }
  if (session.mode === "race" && tallow.status === "failed") {
    return { text: `${name}: scripted baseline · trained brain failed to load`, title: tallow.error };
  }
  return { text: `${name}: ${SCRIPTED_BRAIN.label} · not trained yet`, title: "The agent in this mode is a hand-written baseline, not a trained model." };
}

function readUrlSeed(): number | null {
  if (typeof window === "undefined") return null;
  const raw = new URLSearchParams(window.location.search).get("seed");
  if (raw === null || !/^\d{1,10}$/.test(raw)) return null;
  const n = Number(raw);
  return n <= 2_000_000_000 ? n : null;
}

function hint(tick: number, mode: Mode, touch: boolean): string | null {
  const s = tick / SPEC.tick_hz;
  const e = touch ? "tap E" : "press E (or Space)";
  if (s < 5) return touch ? "Move with the arrow pad." : "Move with WASD or the arrow keys.";
  if (s < 10) return `Stand on an ember cart and ${e} to pick up embers.`;
  if (s < 15) return `Walk to a lantern and ${e} to feed it. Lit lanterns score at dawn.`;
  if (s < 20)
    return mode === "race"
      ? "Tallow lights its own lanterns. Press E on a rival lantern to douse it."
      : "Wick lights lanterns with you. Shades steal the embers you carry.";
  if (s < 26) return `The Fence (gold) sells tools for embers: stand next to it and ${e}. ${touch ? "Tap T" : "Press Q"} to use a tool.`;
  if (s < 32) return `Snuff (violet) steals from lone Keepers. ${touch ? "Tap E" : "Press E"} next to Snuff to scare it and take its loot.`;
  return null;
}

export default function PlayGame() {
  const [phase, setPhase] = useState<Phase>("menu");
  const [mode, setMode] = useState<Mode>("race");
  const [mapChoice, setMapChoice] = useState<MapChoice>("daily");
  const [urlSeed, setUrlSeed] = useState<number | null>(null);
  const [share, setShare] = useState(false);
  const [session, setSession] = useState<GameSession | null>(null);
  const [hud, setHud] = useState<Hud | null>(null);
  const [upload, setUpload] = useState<UploadStatus | null>(null);
  const [gameKey, setGameKey] = useState(0);
  const [touch, setTouch] = useState(false);
  const [tallow, setTallow] = useState<BrainState>({ status: "loading" });
  const [shades, setShades] = useState<NetState>({ status: "loading" });
  const [quality, setQuality] = useState<Quality>("high");
  const sessionRef = useRef<GameSession | null>(null);

  useEffect(() => {
    const s = readUrlSeed();
    setUrlSeed(s);
    if (s !== null) setMapChoice("url");
    setShare(getConsent());
    setQuality(readStoredQuality());
    setTouch(window.matchMedia("(pointer: coarse)").matches);
    let live = true;
    loadShippedBrain("tallow", "Tallow")
      .then((brain) => live && setTallow({ status: "ready", brain }))
      .catch((e: unknown) => live && setTallow({ status: "failed", error: e instanceof Error ? e.message : String(e) }));
    loadShippedNet("shades")
      .then((shipped) => live && setShades({ status: "ready", shipped }))
      .catch((e: unknown) => live && setShades({ status: "failed", error: e instanceof Error ? e.message : String(e) }));
    return () => {
      live = false;
    };
  }, []);

  const start = useCallback(
    (seed: number, m: Mode) => {
      // Tallow's trained brain is a rival; co-op Wick stays scripted until Wick is trained (Week 9).
      const brain = m === "race" && tallow.status === "ready" ? tallow.brain : SCRIPTED_BRAIN;
      // The trained Shades hunt in both modes; their random stream is seeded from this night's map seed.
      const shadeBrain =
        shades.status === "ready" ? netShadeBrain(shades.shipped.entry, shades.shipped.net, seed, "Shades") : SCRIPTED_SHADES;
      const s = new GameSession(seed, m, brain, shadeBrain);
      sessionRef.current = s;
      if (process.env.NODE_ENV !== "production") (window as unknown as { __lf?: GameSession }).__lf = s; // dev-only debugging handle
      setSession(s);
      setUpload(null);
      setGameKey((k) => k + 1);
      setPhase("playing");
    },
    [tallow, shades],
  );

  const changeQuality = useCallback((q: Quality) => {
    setQuality(q);
    try {
      window.localStorage.setItem(QUALITY_KEY, q);
    } catch {
      // storage blocked: the choice lasts for this page only
    }
  }, []);

  const seedFor = (choice: MapChoice): number =>
    choice === "url" && urlSeed !== null ? urlSeed : choice === "daily" ? dailySeed() : randomTrainSeed();

  const togglePause = useCallback(() => {
    const s = sessionRef.current;
    if (!s || s.done) return;
    s.paused = !s.paused;
    s.releaseAll();
    setPhase(s.paused ? "paused" : "playing");
  }, []);

  // Keyboard, while a game exists.
  useEffect(() => {
    if (!session) return;
    return bindKeyboard(session, togglePause);
  }, [session, togglePause]);

  // HUD refresh at 10 Hz, and the end-of-night transition.
  useEffect(() => {
    if (!session) return;
    let dawnTimer = 0;
    const id = window.setInterval(() => {
      const me = session.sim.lighters[0];
      const fence = session.sim.merchant;
      const tally = lanternTally(session.sim.lanterns, me.team);
      setHud({
        ticksLeft: SPEC.ticks_per_night - session.sim.tick,
        carry: me.carry,
        human: session.humanScore(),
        agent: session.agentScore(),
        stunned: me.stun > 0,
        tick: session.sim.tick,
        tool: me.tool,
        charges: me.charges,
        offer: fence ? fence.offer : 0,
        price: fence ? fence.price : 0,
        nearFence: fence !== null && Math.abs(fence.x - me.x) + Math.abs(fence.y - me.y) <= 1,
        lit: tally.mine,
        rivalLit: tally.rival,
        dark: tally.dark,
      });
      if (session.done) {
        window.clearInterval(id);
        // Let the dawn camera move play before the result card covers the market.
        setPhase("sunrise");
        dawnTimer = window.setTimeout(() => setPhase("dawn"), DAWN_PANEL_DELAY_MS);
        void uploadRun((anon) => session.toRecord(anon)).then(setUpload);
      }
    }, 100);
    return () => {
      window.clearInterval(id);
      window.clearTimeout(dawnTimer);
    };
  }, [session]);

  const onShareChange = (yes: boolean) => {
    setConsent(yes);
    setShare(getConsent());
  };

  const touchDir = (dir: number, down: boolean) => {
    const s = sessionRef.current;
    if (!s) return;
    if (down) s.pressDir(dir);
    else s.releaseDir(dir);
  };

  const secondsLeft = hud ? Math.ceil(hud.ticksLeft / SPEC.tick_hz) : 0;
  const clock = `${Math.floor(secondsLeft / 60)}:${String(secondsLeft % 60).padStart(2, "0")}`;
  const tip = hud && phase === "playing" ? hint(hud.tick, session?.mode ?? mode, touch) : null;

  return (
    <div className="relative h-[100dvh] w-full select-none overflow-hidden bg-night text-paleeye">
      {session && (
        <div className="absolute inset-0">
          {/* Antialiasing is fixed when the WebGL context is made, so a quality change remounts the canvas.
              The game state lives in the session, not the scene, so the night carries on. */}
          <MarketScene key={`${gameKey}-${quality}`} session={session} quality={quality} />
        </div>
      )}

      {/* HUD */}
      {session && hud && phase !== "menu" && (
        <div className="pointer-events-none absolute inset-x-0 top-0 flex flex-wrap items-start justify-between gap-3 p-4">
          <div className="rounded-2xl bg-ink/70 px-4 py-2 backdrop-blur">
            <div className="text-xs uppercase tracking-widest text-paleeye/60">Until dawn</div>
            <div className="font-display text-3xl tabular-nums">{clock}</div>
            <div className="mt-1 text-xs tabular-nums text-paleeye/70" aria-label="Lanterns lit">
              <span className="text-ember">{hud.lit} {session.mode === "coop" ? "lit" : "yours"}</span>
              {session.mode === "race" && <span className="text-tallow"> · {hud.rivalLit} Tallow</span>}
              <span> · {hud.dark} dark</span>
            </div>
          </div>
          <div className="flex gap-3">
            <div className="rounded-2xl bg-ink/70 px-4 py-2 text-center backdrop-blur">
              <div className="text-xs uppercase tracking-widest text-ember">{session.mode === "coop" ? "Team" : "You"}</div>
              <div className="font-display text-3xl tabular-nums text-ember">{hud.human}</div>
            </div>
            {session.mode === "race" && (
              <div className="rounded-2xl bg-ink/70 px-4 py-2 text-center backdrop-blur">
                <div className="text-xs uppercase tracking-widest text-tallow">{AGENT_NAME.race}</div>
                <div className="font-display text-3xl tabular-nums text-tallow">{hud.agent}</div>
              </div>
            )}
          </div>
          <div className="w-full sm:w-auto">
            <span
              className={`rounded-full border bg-ink/70 px-3 py-1 text-[11px] uppercase tracking-widest ${
                session.brain.learned ? "border-tallow/50 text-tallow" : "border-paleeye/30 text-paleeye/80"
              }`}
              title={brainBadge(session, tallow).title}
            >
              {brainBadge(session, tallow).text}
            </span>
            <span
              className={`ml-2 rounded-full border bg-ink/70 px-3 py-1 text-[11px] uppercase tracking-widest ${
                session.shadeBrain.learned ? "border-haze/50 text-haze" : "border-paleeye/30 text-paleeye/80"
              }`}
              title={shadeBadge(session, shades).title}
            >
              {shadeBadge(session, shades).text}
            </span>
          </div>
        </div>
      )}

      {session && hud && phase === "playing" && (
        <div className="pointer-events-none absolute inset-x-0 bottom-0 flex flex-col items-center gap-3 p-4">
          {tip && <div className="rounded-full bg-ink/80 px-4 py-2 text-sm">{tip}</div>}
          <div className="flex items-center gap-2 rounded-full bg-ink/70 px-4 py-2 text-sm">
            <span className="text-paleeye/70">Embers</span>
            {Array.from({ length: SPEC.max_carry }, (_, i) => (
              <span
                key={i}
                className={`inline-block h-3 w-3 rounded-full ${i < hud.carry ? "bg-ember shadow-[0_0_8px_#FFB347]" : "bg-paleeye/20"}`}
              />
            ))}
            {hud.stunned && <span className="ml-2 text-kiln">Caught by a Shade</span>}
            <span className="ml-3 text-paleeye/70">Tool</span>
            {hud.tool > 0 ? (
              <span title={TOOL_HELP[hud.tool]}>
                <span className="inline-block h-3 w-3 rounded-sm align-middle" style={{ background: TOOL_COLOR[hud.tool] }} />{" "}
                {TOOL_NAME[hud.tool]} ×{hud.charges}
              </span>
            ) : (
              <span className="text-paleeye/40">none</span>
            )}
          </div>
          {hud.offer > 0 && (hud.nearFence || hud.tick < 30 * SPEC.tick_hz) && (
            <div className="rounded-full bg-ink/70 px-4 py-1.5 text-xs text-paleeye/80">
              The Fence sells{" "}
              <span style={{ color: TOOL_COLOR[hud.offer] }}>{TOOL_NAME[hud.offer]}</span> ({TOOL_HELP[hud.offer]}) for{" "}
              {hud.price} {hud.price === 1 ? "ember" : "embers"}
              {hud.nearFence && hud.tool === 0 && (hud.carry >= hud.price ? " · press E to buy" : " · not enough embers")}
              {hud.nearFence && hud.tool > 0 && " · you already hold a tool"}
            </div>
          )}
        </div>
      )}

      {/* Touch controls (shown on coarse pointers only) */}
      {session && phase === "playing" && (
        <div className="touch-controls absolute inset-x-0 bottom-32 hidden items-end justify-between px-6">
          <div className="grid grid-cols-3 gap-1">
            {[
              [null, 1, null],
              [4, null, 3],
              [null, 2, null],
            ].flatMap((row, r) =>
              row.map((dir, c) =>
                dir === null ? (
                  <span key={`${r}${c}`} />
                ) : (
                  <button
                    key={`${r}${c}`}
                    aria-label={["", "North", "South", "East", "West"][dir]}
                    className="h-14 w-14 rounded-xl bg-ink/70 text-2xl active:bg-ember/40"
                    onPointerDown={(e) => {
                      e.currentTarget.setPointerCapture(e.pointerId);
                      touchDir(dir, true);
                    }}
                    onPointerUp={() => touchDir(dir, false)}
                    onPointerCancel={() => touchDir(dir, false)}
                  >
                    {["", "▲", "▼", "▶", "◀"][dir]}
                  </button>
                ),
              ),
            )}
          </div>
          <div className="flex flex-col gap-3">
            <button aria-label="Pause" className="h-12 w-12 self-end rounded-full bg-ink/70" onClick={togglePause}>
              ❚❚
            </button>
            <div className="flex items-end gap-2">
              <div className="flex flex-col gap-2">
                <button
                  aria-label="Use tool"
                  className="h-12 w-12 rounded-full bg-ink/70 text-sm font-semibold"
                  onPointerDown={() => sessionRef.current?.queueTool()}
                >
                  T
                </button>
                <button
                  aria-label="Ping"
                  className="h-12 w-12 rounded-full bg-ink/70 text-sm font-semibold"
                  onPointerDown={() => sessionRef.current?.queuePing()}
                >
                  !
                </button>
              </div>
              <button
                aria-label="Interact"
                className="h-20 w-20 rounded-full bg-ember/80 font-semibold text-ink active:bg-ember"
                onPointerDown={() => sessionRef.current?.queueInteract()}
              >
                E
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Start menu */}
      {phase === "menu" && (
        <div className="absolute inset-0 flex items-center justify-center bg-ink/80 p-4">
          <div className="w-full max-w-md rounded-3xl border border-paleeye/15 bg-night p-6 shadow-2xl">
            <h1 className="font-display text-4xl lowercase">lanternfall</h1>
            <p className="mt-1 text-sm text-paleeye/70">
              One night on Canal Walk. Keep your lanterns lit until dawn.
            </p>

            <fieldset className="mt-6">
              <legend className="text-xs uppercase tracking-widest text-paleeye/60">Mode</legend>
              <div className="mt-2 grid grid-cols-2 gap-2">
                {(
                  [
                    ["race", "Race the Moth", "You vs Tallow, a trained brain: most lit lanterns at dawn wins."],
                    ["coop", "Lamplighters", "You and Wick share one score against the Shades."],
                  ] as const
                ).map(([m, title, desc]) => (
                  <button
                    key={m}
                    onClick={() => setMode(m)}
                    className={`rounded-2xl border p-3 text-left ${mode === m ? "border-ember bg-ember/10" : "border-paleeye/15"}`}
                  >
                    <div className="font-semibold">{title}</div>
                    <div className="mt-1 text-xs text-paleeye/70">{desc}</div>
                  </button>
                ))}
              </div>
            </fieldset>

            <fieldset className="mt-5">
              <legend className="text-xs uppercase tracking-widest text-paleeye/60">Map</legend>
              <div className="mt-2 flex flex-wrap gap-2">
                {(["daily", "random", ...(urlSeed !== null ? (["url"] as const) : [])] as MapChoice[]).map((c) => (
                  <button
                    key={c}
                    onClick={() => setMapChoice(c)}
                    className={`rounded-full border px-4 py-1.5 text-sm ${mapChoice === c ? "border-ember text-ember" : "border-paleeye/20"}`}
                  >
                    {c === "daily" ? "Today's market" : c === "random" ? "Random" : `Seed ${urlSeed}`}
                  </button>
                ))}
              </div>
            </fieldset>

            <label className="mt-5 flex items-start gap-3 rounded-2xl border border-paleeye/15 p-3 text-sm">
              <input
                type="checkbox"
                className="mt-1 accent-ember"
                checked={share}
                onChange={(e) => onShareChange(e.target.checked)}
              />
              <span>
                <span className="font-semibold">Share my runs to help train Wick</span>
                <span className="mt-1 block text-xs text-paleeye/70">
                  Off by default. If on, each finished night sends your key presses, the map seed and the scores,
                  tagged with a random id kept in this browser. No name, email or IP address is stored. Turning it off
                  deletes the id.
                  {!RUNS_ENDPOINT && " (This build has no upload server configured, so nothing is sent.)"}
                </span>
              </span>
            </label>

            <div className="mt-4 space-y-1 text-xs text-paleeye/60" aria-live="polite">
              {mode === "race" && (
                <div>
                  {tallow.status === "loading" && "Loading Tallow's trained brain…"}
                  {tallow.status === "ready" && "Tallow's trained brain is loaded (checked against its sha256)."}
                  {tallow.status === "failed" && "Tallow's trained brain did not load, so this night uses the scripted baseline."}
                </div>
              )}
              <div>
                {shades.status === "loading" && "Loading the Shades' trained brain…"}
                {shades.status === "ready" && "The Shades' trained brain is loaded (checked against its sha256)."}
                {shades.status === "failed" && "The Shades' trained brain did not load, so this night uses the scripted Shades."}
              </div>
            </div>

            <div className="mt-4">
              <QualityToggle quality={quality} onChange={changeQuality} />
            </div>

            <button
              disabled={(mode === "race" && tallow.status === "loading") || shades.status === "loading"}
              onClick={() => start(seedFor(mapChoice), mode)}
              className="mt-4 w-full rounded-full bg-ember py-3 font-semibold text-ink hover:brightness-110 disabled:opacity-50"
            >
              Light the first lantern
            </button>
            <Link href="/room/" className="mt-3 block text-center text-sm text-paleeye/70 underline underline-offset-4 hover:text-ember">
              Play with a friend instead
            </Link>
            <div className="mt-4 text-center text-xs text-paleeye/50">
              WASD / arrows to move · E or Space to interact · Q to use a tool · F to ping · Esc to pause ·{" "}
              <Link href="/" className="underline">
                Back
              </Link>
            </div>
          </div>
        </div>
      )}

      {/* Pause */}
      {phase === "paused" && (
        <div className="absolute inset-0 flex items-center justify-center bg-ink/70">
          <div className="flex flex-col items-center gap-3 rounded-3xl bg-night p-6">
            <div className="font-display text-3xl">Paused</div>
            <button onClick={togglePause} className="w-48 rounded-full bg-ember py-2 font-semibold text-ink">
              Resume
            </button>
            <QualityToggle quality={quality} onChange={changeQuality} />
            <button
              onClick={() => {
                setSession(null);
                sessionRef.current = null;
                setPhase("menu");
              }}
              className="w-48 rounded-full border border-paleeye/30 py-2"
            >
              Quit to menu
            </button>
          </div>
        </div>
      )}

      {/* Dawn card */}
      {phase === "dawn" && session && hud && (
        <div className="absolute inset-0 flex items-center justify-center bg-ink/70 p-4">
          <div className="w-full max-w-sm rounded-3xl border border-paleeye/15 bg-night p-6 text-center">
            <div className="text-xs uppercase tracking-widest text-paleeye/60">Dawn · seed {session.seed}</div>
            <div className="mt-2 font-display text-4xl">
              {session.mode === "coop"
                ? `Team score ${hud.human}`
                : hud.human > hud.agent
                  ? "You out-lit Tallow"
                  : hud.human < hud.agent
                    ? "Tallow out-lit you"
                    : "A tie at dawn"}
            </div>
            {session.mode === "race" && (
              <div className="mt-3 flex justify-center gap-6 font-display text-2xl tabular-nums">
                <span className="text-ember">You {hud.human}</span>
                <span className="text-tallow">Tallow {hud.agent}</span>
              </div>
            )}
            <div className="mt-3 text-xs text-paleeye/60">
              {upload === "sent" && "Run shared. Thank you."}
              {upload === "failed" && "Could not share this run. Nothing was retried."}
              {upload === "no-endpoint" && "Sharing is on, but this build has no upload server."}
              {upload === "not-opted-in" && "This run stayed on your device."}
            </div>
            <div className="mt-5 grid gap-2">
              <button
                onClick={() => start(session.seed, session.mode)}
                className="rounded-full bg-ember py-2 font-semibold text-ink"
              >
                Rematch (same map)
              </button>
              <button onClick={() => start(randomTrainSeed(), session.mode)} className="rounded-full border border-paleeye/30 py-2">
                New map
              </button>
              <button
                onClick={() => {
                  setSession(null);
                  sessionRef.current = null;
                  setPhase("menu");
                }}
                className="rounded-full py-2 text-paleeye/70 hover:text-paleeye"
              >
                Menu
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
