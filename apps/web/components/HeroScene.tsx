"use client";

/**
 * The home hero (Phase 6.7): a real race night played live in this browser by the shipped brains.
 * Tallow and the Shades are the trained nets from public/models, checked against their sha256 as
 * in /play; the Keeper is the scripted stand-in from the Python golden files (lib/game/attract.ts).
 * If a net fails to load, its scripted baseline plays instead and the caption says so.
 *
 * It starts only once the page has loaded and its shaders are compiled (MarketScene's Precompile),
 * stops drawing when scrolled out of view, and waits for a click when the system asks for reduced
 * motion.
 */

import dynamic from "next/dynamic";
import { useCallback, useEffect, useRef, useState } from "react";
import { SCRIPTED_BRAIN, SCRIPTED_SHADES, netBrain, netShadeBrain } from "@/lib/game/agents";
import { ATTRACT_NEXT_MS, ATTRACT_SEEDS, attractSession, nextAttractSeed } from "@/lib/game/attract";
import { readQuality, type Quality } from "@/lib/game/feel";
import { loadShippedNet, type ShippedNet } from "@/lib/game/loadBrain";
import type { GameSession } from "@/lib/game/session";
import { SPEC } from "@/lib/sim2/sim";

const MarketScene = dynamic(() => import("./play/MarketScene"), {
  ssr: false,
  loading: () => <div className="h-full w-full bg-night" aria-hidden />,
});

type Nets = { tallow: ShippedNet | null; shades: ShippedNet | null };

interface Live {
  seed: number;
  keeper: number;
  tallow: number;
  secondsLeft: number;
}

function newNight(seed: number, nets: Nets): GameSession {
  const tallow = nets.tallow ? netBrain(nets.tallow.entry, nets.tallow.net, "Tallow") : SCRIPTED_BRAIN;
  const shades = nets.shades ? netShadeBrain(nets.shades.entry, nets.shades.net, seed, "Shades") : SCRIPTED_SHADES;
  return attractSession(seed, tallow, shades);
}

/** Resolves after the window's load event and an idle moment, so the hero never delays the page. */
function afterLoad(): Promise<void> {
  return new Promise((resolve) => {
    const idle = () =>
      "requestIdleCallback" in window ? window.requestIdleCallback(() => resolve(), { timeout: 2000 }) : setTimeout(resolve, 200);
    if (document.readyState === "complete") idle();
    else window.addEventListener("load", idle, { once: true });
  });
}

export default function HeroScene() {
  const box = useRef<HTMLDivElement>(null);
  const [nets, setNets] = useState<Nets | null>(null);
  const [session, setSession] = useState<GameSession | null>(null);
  const [quality, setQuality] = useState<Quality>("high");
  const [visible, setVisible] = useState(true);
  const [held, setHeld] = useState(false); // reduced motion: wait for a click
  const [live, setLive] = useState<Live | null>(null);
  // Each night gets a new canvas (and WebGL context), whose shaders are compiled before it is drawn.
  const [compiled, setCompiled] = useState(false);
  const onCompiled = useCallback(() => setCompiled(true), []);

  // Load both nets (in parallel) once the page is idle; a failure falls back to the scripted brain.
  useEffect(() => {
    let on = true;
    try {
      setQuality(readQuality(window.localStorage));
    } catch {
      // storage blocked: keep High
    }
    setHeld(window.matchMedia("(prefers-reduced-motion: reduce)").matches);
    void afterLoad().then(async () => {
      const [tallow, shades] = await Promise.all([
        loadShippedNet("tallow").catch(() => null),
        loadShippedNet("shades").catch(() => null),
      ]);
      if (on) setNets({ tallow, shades });
    });
    return () => {
      on = false;
    };
  }, []);

  useEffect(() => {
    if (nets && !session) setSession(newNight(ATTRACT_SEEDS[0], nets));
  }, [nets, session]);

  // Stop drawing and ticking while the hero is off screen.
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const io = new IntersectionObserver(([e]) => setVisible(e.isIntersecting), { threshold: 0.05 });
    io.observe(el);
    return () => io.disconnect();
  }, []);

  useEffect(() => {
    if (session) session.paused = held || !visible || !compiled;
  }, [session, held, visible, compiled]);

  // Caption refresh at 4 Hz, and the next night after dawn.
  useEffect(() => {
    if (!session || !nets) return;
    let next = 0;
    const id = window.setInterval(() => {
      setLive({
        seed: session.seed,
        keeper: session.humanScore(),
        tallow: session.agentScore(),
        secondsLeft: Math.ceil((SPEC.ticks_per_night - session.sim.tick) / SPEC.tick_hz),
      });
      if (session.done && !next) {
        next = window.setTimeout(() => {
          setCompiled(false);
          setSession(newNight(nextAttractSeed(session.seed), nets));
        }, ATTRACT_NEXT_MS);
      }
    }, 250);
    return () => {
      window.clearInterval(id);
      window.clearTimeout(next);
    };
  }, [session, nets]);

  const play = useCallback(() => setHeld(false), []);

  const tallowText = nets?.tallow ? "trained brain (BC + PPO)" : "scripted (trained brain did not load)";
  const shadesText = nets?.shades ? "trained team brain (PPO, shared by every Shade)" : "scripted (trained brain did not load)";
  const clock = live ? `${Math.floor(live.secondsLeft / 60)}:${String(live.secondsLeft % 60).padStart(2, "0")}` : "";

  return (
    <div ref={box} className="relative h-full w-full bg-night">
      <div
        className="absolute inset-0 lg:left-[30%]"
        role="img"
        aria-label={
          session
            ? `A live race night on Canal Walk, seed ${session.seed}, played by the trained Tallow and Shades against a scripted Keeper`
            : "Canal Walk at night"
        }
      >
        {session ? (
          <MarketScene
            key={session.seed}
            session={session}
            quality={quality}
            active={visible && compiled}
            onCompiled={compiled ? undefined : onCompiled}
          />
        ) : (
          <div className="h-full w-full bg-night" />
        )}
      </div>
      {session && live && (
        <div className="absolute right-3 top-3 z-20 max-w-[15rem] rounded-2xl bg-ink/75 px-3 py-2 text-[11px] text-paleeye/80 backdrop-blur sm:right-6 sm:top-6 sm:max-w-[19rem] sm:px-4 sm:py-3 sm:text-xs">
          <div className="flex items-center gap-2 font-semibold uppercase tracking-widest text-paleeye">
            <span className={`inline-block h-2 w-2 rounded-full ${held ? "bg-paleeye/40" : "bg-ember"}`} aria-hidden />
            {held ? "Paused" : "Live in your browser"} · seed {live.seed} · {clock}
          </div>
          <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
            <dt className="text-tallow">Tallow {live.tallow}</dt>
            <dd>{tallowText}</dd>
            <dt className="text-ember">Keeper {live.keeper}</dt>
            <dd>scripted stand-in, 30% random moves</dd>
            <dt className="text-haze">Shades</dt>
            <dd>{shadesText}</dd>
          </dl>
          {held && (
            <button onClick={play} className="mt-3 w-full rounded-full bg-ember py-1.5 font-semibold text-ink">
              Play the live night
            </button>
          )}
        </div>
      )}
    </div>
  );
}
