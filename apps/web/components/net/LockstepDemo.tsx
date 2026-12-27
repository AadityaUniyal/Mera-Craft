"use client";

/**
 * Two lockstep peers in one tab (Phase 7.1). The host and a guest each run their own copy of the
 * night over a simulated network (LoopbackNet) whose latency and jitter you can change while it
 * runs. Each copy is drawn from its own sim, with the debug overlay under it. The button changes
 * one number in the guest's copy, and the next hash check catches it.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { SCRIPTED_SHADES, netShadeBrain } from "@/lib/game/agents";
import { keeperStandIn } from "@/lib/game/attract";
import { DIR_KEYS, INTERACT_KEYS, PING_KEYS, TOOL_KEYS } from "@/lib/game/input";
import { loadShippedNet, type ShippedNet } from "@/lib/game/loadBrain";
import { randomTrainSeed } from "@/lib/game/session";
import { ScriptedLighter } from "@/lib/sim2/brains";
import { ACT_INTERACT, ACT_PING, ACT_STAY, ACT_TOOL, BLOCK, BRIDGE, SPEC, VOID, WATER, type Sim } from "@/lib/sim2/sim";
import { DEFAULT_DELAY, LockstepPeer, TICK_MS } from "@/lib/net/lockstep";
import { LoopbackNet } from "@/lib/net/loopback";
import LockstepOverlay from "./LockstepOverlay";

const TEAM = ["#FFB347", "#63E6D2"];
const CELL: Record<number, string> = { [BLOCK]: "#0D0B14", [WATER]: "#1F5C63", [BRIDGE]: "#6b5640", [VOID]: "#07060b" };

/** The Keeper's input: the scripted stand-in until a key is pressed, then the keyboard. */
class KeeperInput {
  held: number[] = [];
  queued = 0;
  tapped = 0;
  human = false;
  constructor(private readonly standIn: (sim: Sim) => number) {}
  sample(sim: Sim): number {
    if (!this.human) return this.standIn(sim);
    const tapped = this.tapped;
    this.tapped = 0;
    if (this.queued) {
      const a = this.queued;
      this.queued = 0;
      return a;
    }
    return this.held.length ? this.held[this.held.length - 1] : tapped || ACT_STAY;
  }
}

interface Night {
  net: LoopbackNet;
  host: LockstepPeer;
  guest: LockstepPeer;
  keeper: KeeperInput;
}

function newNight(seed: number, delay: number, latency: number, jitter: number, shades: ShippedNet | null): Night {
  const net = new LoopbackNet(latency, jitter, seed + 1);
  const room = { seed, mode: "race" as const, host: "host", seats: { host: 0, guest: 1 }, delay };
  const host = new LockstepPeer({
    room,
    transport: net.endpoint("host"),
    shadeBrain: shades ? netShadeBrain(shades.entry, shades.net, seed, "Shades") : SCRIPTED_SHADES,
  });
  const guest = new LockstepPeer({ room, transport: net.endpoint("guest") });
  const keeper = new KeeperInput(keeperStandIn(seed));
  host.sample = (sim) => keeper.sample(sim);
  const guestPlayer = new ScriptedLighter(seed + 888, 1, 30);
  guest.sample = (sim) => guestPlayer.act(sim, 1);
  host.start();
  guest.start();
  return { net, host, guest, keeper };
}

function draw(canvas: HTMLCanvasElement | null, sim: Sim): void {
  const ctx = canvas?.getContext("2d");
  if (!canvas || !ctx) return;
  const px = canvas.width / sim.size;
  ctx.fillStyle = "#1B1838";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  for (let y = 0; y < sim.size; y++)
    for (let x = 0; x < sim.size; x++) {
      const c = sim.grid[y][x];
      ctx.fillStyle = CELL[c] ?? (sim.height[y][x] > 0 ? "#3a3462" : "#2a2546");
      ctx.fillRect(x * px, y * px, px - 1, px - 1);
    }
  const dot = (x: number, y: number, r: number, fill: string) => {
    ctx.fillStyle = fill;
    ctx.beginPath();
    ctx.arc((x + 0.5) * px, (y + 0.5) * px, r * px, 0, Math.PI * 2);
    ctx.fill();
  };
  for (const l of sim.lanterns) dot(l.x, l.y, 0.22, l.light > 0 && l.owner >= 0 ? TEAM[l.owner] ?? TEAM[0] : "#4a4566");
  for (const s of sim.shades) dot(s.x, s.y, 0.36, s.sated > 0 ? "#5c5480" : "#E8E6FF");
  if (sim.thief) dot(sim.thief.x, sim.thief.y, 0.3, "#E58FA0");
  if (sim.merchant) dot(sim.merchant.x, sim.merchant.y, 0.3, "#5A8F6A");
  sim.lighters.forEach((l) => dot(l.x, l.y, 0.42, TEAM[l.team]));
}

const clock = (tick: number) => {
  const left = Math.max(0, SPEC.ticks_per_night - tick) / SPEC.tick_hz;
  return `${Math.floor(left / 60)}:${String(Math.floor(left % 60)).padStart(2, "0")}`;
};

export default function LockstepDemo() {
  const [latency, setLatency] = useState(60);
  const [jitter, setJitter] = useState(40);
  const [delay, setDelay] = useState(DEFAULT_DELAY);
  const [seed, setSeed] = useState(21);
  const [shades, setShades] = useState<ShippedNet | null | undefined>(undefined);
  const [night, setNight] = useState<Night | null>(null);
  const [, setFrame] = useState(0);
  const [faulted, setFaulted] = useState<number | null>(null);
  const hostCanvas = useRef<HTMLCanvasElement>(null);
  const guestCanvas = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    loadShippedNet("shades").then(setShades, () => setShades(null));
  }, []);

  useEffect(() => {
    if (shades === undefined) return;
    setFaulted(null);
    setNight(newNight(seed, delay, latency, jitter, shades));
    // Latency and jitter change the running net below; a new room only for seed, delay or brains.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [seed, delay, shades]);

  useEffect(() => {
    if (!night) return;
    night.net.latencyMs = latency;
    night.net.jitterMs = jitter;
  }, [night, latency, jitter]);

  useEffect(() => {
    if (!night) return;
    let raf = 0;
    let last = performance.now();
    let shown = 0;
    const loop = (now: number) => {
      const dt = Math.min(now - last, 100);
      last = now;
      night.net.advance(dt);
      night.host.update(dt);
      night.guest.update(dt);
      draw(hostCanvas.current, night.host.sim);
      draw(guestCanvas.current, night.guest.sim);
      if (now - shown > 250) {
        shown = now;
        setFrame((f) => f + 1);
      }
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [night]);

  useEffect(() => {
    if (!night) return;
    const k = night.keeper;
    const down = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement | null)?.closest("input, button, select")) return;
      const dir = DIR_KEYS[e.code];
      let used = true;
      if (dir) {
        k.held = [...k.held.filter((d) => d !== dir), dir];
        k.tapped = dir;
      } else if (INTERACT_KEYS.has(e.code)) k.queued = ACT_INTERACT;
      else if (TOOL_KEYS.has(e.code)) k.queued = ACT_TOOL;
      else if (PING_KEYS.has(e.code)) k.queued = ACT_PING;
      else used = false;
      if (used) {
        k.human = true;
        e.preventDefault();
      }
    };
    const up = (e: KeyboardEvent) => {
      const dir = DIR_KEYS[e.code];
      if (dir) k.held = k.held.filter((d) => d !== dir);
    };
    const blur = () => {
      k.held = [];
    };
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    window.addEventListener("blur", blur);
    return () => {
      window.removeEventListener("keydown", down);
      window.removeEventListener("keyup", up);
      window.removeEventListener("blur", blur);
    };
  }, [night]);

  const injectFault = useCallback(() => {
    if (!night || night.guest.done || night.guest.desync) return;
    night.guest.sim.lighters[0].score += 1;
    setFaulted(night.guest.tick);
  }, [night]);

  const restart = () => {
    setFaulted(null);
    setNight(newNight(seed, delay, latency, jitter, shades ?? null));
  };

  const size = night?.host.sim.size ?? 16;
  const px = Math.max(16, Math.floor(360 / size)) * size;
  const rtt = 2 * latency;
  const budget = delay * TICK_MS;

  return (
    <div>
      <div className="flex flex-wrap items-end gap-x-6 gap-y-3 rounded-md border border-paleeye/15 bg-night/60 p-4 text-sm text-paleeye/80">
        <label className="flex flex-col gap-1">
          <span>One-way latency: {latency} ms</span>
          <input type="range" min={0} max={400} step={10} value={latency} onChange={(e) => setLatency(Number(e.target.value))} />
        </label>
        <label className="flex flex-col gap-1">
          <span>Jitter: up to +{jitter} ms</span>
          <input type="range" min={0} max={300} step={10} value={jitter} onChange={(e) => setJitter(Number(e.target.value))} />
        </label>
        <label className="flex flex-col gap-1">
          <span>Input delay (new night)</span>
          <select className="rounded bg-ink px-2 py-1" value={delay} onChange={(e) => setDelay(Number(e.target.value))}>
            {[1, 2, 3, 4].map((d) => (
              <option key={d} value={d}>
                {d} {d === 1 ? "tick" : "ticks"} ({d * TICK_MS} ms)
              </option>
            ))}
          </select>
        </label>
        <button type="button" onClick={restart} className="rounded border border-paleeye/30 px-3 py-1.5 hover:border-ember hover:text-ember">
          Restart night
        </button>
        <button type="button" onClick={() => setSeed(randomTrainSeed())} className="rounded border border-paleeye/30 px-3 py-1.5 hover:border-ember hover:text-ember">
          New map
        </button>
        <button
          type="button"
          onClick={injectFault}
          disabled={!night || !!night.guest.desync || night.guest.done}
          className="rounded border border-kiln/60 px-3 py-1.5 text-kiln hover:bg-kiln/10 disabled:opacity-40"
        >
          Change one number on the guest
        </button>
      </div>
      <p className="mt-3 text-sm text-paleeye/60">
        Seed {seed} · {night ? clock(night.host.tick) : "loading"} left · round trip about {rtt}
        {jitter ? `–${rtt + 2 * jitter}` : ""} ms against a budget of {budget} ms
        {rtt + 2 * jitter > budget ? ": expect the host to wait" : ": the host should never wait"}.
        {" "}Keeper: {night?.keeper.human ? "you (arrow keys or WASD, E, Q, F)" : "scripted stand-in until you press a key"}. Guest:
        scripted stand-in. Shades: {shades ? "trained team brain, run on the host only" : shades === null ? "scripted (trained brain did not load)" : "loading"}.
        {faulted !== null && ` Fault injected on the guest at tick ${faulted}.`}
      </p>
      {night && (
        <div className="mt-4 grid gap-6 md:grid-cols-2">
          {(
            [
              ["Host", night.host, hostCanvas],
              ["Guest", night.guest, guestCanvas],
            ] as const
          ).map(([name, peer, ref]) => (
            <div key={name} className="flex flex-col gap-3">
              <canvas
                ref={ref}
                width={px}
                height={px}
                className="aspect-square w-full max-w-[420px] rounded-md"
                role="img"
                aria-label={`${name}'s copy of the night, drawn from above`}
              />
              <LockstepOverlay name={`${name}'s copy`} peer={peer} />
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
