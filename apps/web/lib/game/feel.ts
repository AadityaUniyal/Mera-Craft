/**
 * Game feel for /play (Phase 6.6): pure functions and a fixed-size particle pool.
 * Nothing here reads or changes the sim's rules: it only shapes how ticks are shown.
 * The one timing effect, hitstop, delays the *wall clock* of the next tick; the actions
 * per tick, and so run records and replays, are unchanged.
 */

/** Wall-clock pause after the human is caught by a Shade. */
export const HITSTOP_MS = 120;
/** Camera shake after a catch. */
export const SHAKE_S = 0.35;
export const SHAKE_AMP = 0.18;
/** Dawn camera move. */
export const DAWN_MOVE_S = 3;
/** The dawn panel waits for most of the camera move. */
export const DAWN_PANEL_DELAY_MS = 2200;
/** Lantern flare after its light goes up. */
export const FLARE_S = 0.6;

export const clamp01 = (x: number) => (x < 0 ? 0 : x > 1 ? 1 : x);
export const easeInOutCubic = (t: number) => {
  const x = clamp01(t);
  return x < 0.5 ? 4 * x * x * x : 1 - (-2 * x + 2) ** 3 / 2;
};

/** Shake offset in world units at `age` seconds after a catch (0 outside the window). Deterministic. */
export function shakeOffset(age: number): [number, number] {
  if (age < 0 || age >= SHAKE_S) return [0, 0];
  const fall = 1 - age / SHAKE_S;
  const a = SHAKE_AMP * fall * fall;
  return [a * Math.sin(age * 71), a * Math.cos(age * 53)];
}

/** Flare strength in [0, 1] at `age` seconds after a lantern brightened: a fast rise, then a fade. */
export function flare(age: number): number {
  if (age < 0 || age >= FLARE_S) return 0;
  const rise = 0.08;
  return age < rise ? age / rise : 1 - (age - rise) / (FLARE_S - rise);
}

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}
export interface CameraPose {
  pos: Vec3;
  target: Vec3;
}

/**
 * The dawn move: from the overhead play view to a lower, closer view across the market,
 * eased over DAWN_MOVE_S. `t` is seconds since dawn.
 */
export function dawnCamera(base: CameraPose, t: number): CameraPose {
  const k = easeInOutCubic(t / DAWN_MOVE_S);
  const end: CameraPose = {
    pos: { x: base.pos.x + 2, y: base.pos.y * 0.42, z: base.pos.z * 1.05 },
    target: { x: base.target.x, y: base.target.y + 0.6, z: base.target.z - 2 },
  };
  const mix = (a: Vec3, b: Vec3): Vec3 => ({ x: a.x + (b.x - a.x) * k, y: a.y + (b.y - a.y) * k, z: a.z + (b.z - a.z) * k });
  return { pos: mix(base.pos, end.pos), target: mix(base.target, end.target) };
}

/** How far the lights have warmed toward dawn, in [0, 1]. */
export const dawnMix = (t: number) => easeInOutCubic(t / DAWN_MOVE_S);

/** Lanterns whose light went up or down between two ticks. */
export function lanternChanges(prev: readonly number[], cur: readonly number[]): { up: number[]; down: number[] } {
  const up: number[] = [];
  const down: number[] = [];
  for (let i = 0; i < cur.length; i++) {
    const p = prev[i] ?? 0;
    if (cur[i] > p) up.push(i);
    else if (cur[i] < p) down.push(i);
  }
  return { up, down };
}

/** How many lanterns are lit, by owner side, for the HUD. */
export function lanternTally(lanterns: readonly { light: number; owner: number }[], myTeam: number): { mine: number; rival: number; dark: number } {
  let mine = 0;
  let rival = 0;
  let dark = 0;
  for (const l of lanterns) {
    if (l.light <= 0) dark++;
    else if (l.owner === myTeam) mine++;
    else rival++;
  }
  return { mine, rival, dark };
}

// ---- particles ----------------------------------------------------------------

/**
 * A fixed pool of ember particles in flat typed arrays. `spawn` reuses a dead slot, or the
 * oldest live one when the pool is full, so play never allocates. Embers drift up, slow down
 * and shrink over their life.
 */
export class EmberPool {
  readonly size: number;
  readonly pos: Float32Array;
  readonly vel: Float32Array;
  readonly age: Float32Array;
  readonly life: Float32Array; // 0 = dead
  readonly scale: Float32Array;
  private next = 0;

  constructor(size: number) {
    this.size = size;
    this.pos = new Float32Array(size * 3);
    this.vel = new Float32Array(size * 3);
    this.age = new Float32Array(size);
    this.life = new Float32Array(size);
    this.scale = new Float32Array(size);
  }

  alive(i: number): boolean {
    return this.life[i] > 0 && this.age[i] < this.life[i];
  }

  count(): number {
    let n = 0;
    for (let i = 0; i < this.size; i++) if (this.alive(i)) n++;
    return n;
  }

  spawn(p: Vec3, v: Vec3, life: number, scale: number): number {
    if (this.size === 0) return -1;
    let slot = -1;
    for (let k = 0; k < this.size; k++) {
      const i = (this.next + k) % this.size;
      if (!this.alive(i)) {
        slot = i;
        break;
      }
    }
    if (slot < 0) {
      // Full: recycle the oldest by age fraction.
      let best = 0;
      for (let i = 1; i < this.size; i++) if (this.age[i] / this.life[i] > this.age[best] / this.life[best]) best = i;
      slot = best;
    }
    this.next = (slot + 1) % this.size;
    const j = slot * 3;
    this.pos[j] = p.x;
    this.pos[j + 1] = p.y;
    this.pos[j + 2] = p.z;
    this.vel[j] = v.x;
    this.vel[j + 1] = v.y;
    this.vel[j + 2] = v.z;
    this.age[slot] = 0;
    this.life[slot] = life;
    this.scale[slot] = scale;
    return slot;
  }

  /** Advance every live ember by dt seconds: drag, a gentle lift, then death at end of life. */
  step(dt: number, lift = 0.6, drag = 1.6): void {
    const f = Math.exp(-drag * dt);
    for (let i = 0; i < this.size; i++) {
      if (!this.alive(i)) continue;
      const j = i * 3;
      this.vel[j] *= f;
      this.vel[j + 1] = this.vel[j + 1] * f + lift * dt;
      this.vel[j + 2] *= f;
      this.pos[j] += this.vel[j] * dt;
      this.pos[j + 1] += this.vel[j + 1] * dt;
      this.pos[j + 2] += this.vel[j + 2] * dt;
      this.age[i] += dt;
      if (this.age[i] >= this.life[i]) this.life[i] = 0;
    }
  }

  /** Size of ember i now (0 when dead): full at birth, gone at end of life. */
  sizeOf(i: number): number {
    if (!this.alive(i)) return 0;
    return this.scale[i] * (1 - this.age[i] / this.life[i]);
  }
}

/** A small deterministic generator for effect randomness (never the sim's streams). */
export function fxRandom(seed: number): () => number {
  let s = seed >>> 0 || 1;
  return () => {
    s ^= s << 13;
    s >>>= 0;
    s ^= s >>> 17;
    s ^= s << 5;
    s >>>= 0;
    return s / 4294967296;
  };
}

// ---- quality presets -------------------------------------------------------------

export type Quality = "high" | "low";
export interface QualitySettings {
  /** Device-pixel-ratio range for the canvas. */
  dpr: [number, number];
  /** Ember particles in the pool. */
  particles: number;
  /** Ambient embers drifting off lit lanterns. */
  ambientEmbers: boolean;
  /** Per-character point lights. */
  characterLights: boolean;
  /** Antialiasing in the WebGL context. */
  antialias: boolean;
}

export const QUALITY: Record<Quality, QualitySettings> = {
  high: { dpr: [1, 2], particles: 320, ambientEmbers: true, characterLights: true, antialias: true },
  low: { dpr: [1, 1], particles: 64, ambientEmbers: false, characterLights: false, antialias: false },
};

export const QUALITY_KEY = "lanternfall.quality";

export function readQuality(storage: Pick<Storage, "getItem"> | null): Quality {
  const v = storage?.getItem(QUALITY_KEY);
  return v === "low" ? "low" : "high";
}
