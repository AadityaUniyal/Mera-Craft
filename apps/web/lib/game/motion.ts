/**
 * Procedural character motion for /play (Phase 6.5). Pure functions of time and sim state, so they
 * are tested without a browser and never touch the simulation: the look can change freely without
 * changing a single tick hash.
 *
 * Conventions: models face +z (south, sim +y); heading is the rotation about y that turns +z toward
 * the direction of travel; t is seconds since the scene started.
 */

const TAU = Math.PI * 2;

/** Heading toward a move of (dx, dy) cells, or the last heading when not moving. */
export function heading(dx: number, dy: number, last: number): number {
  if (Math.abs(dx) < 1e-6 && Math.abs(dy) < 1e-6) return last;
  return Math.atan2(dx, dy);
}

/** Turn from `cur` toward `target` along the shorter arc; rate is in 1/s. */
export function turnToward(cur: number, target: number, dt: number, rate = 14): number {
  let d = (target - cur) % TAU;
  if (d > Math.PI) d -= TAU;
  if (d < -Math.PI) d += TAU;
  return cur + d * Math.min(1, rate * dt);
}

/**
 * Squash and stretch that keeps volume: stretch k > 0 makes the body taller and thinner, k < 0
 * shorter and wider. Returns [width scale, height scale] with width² × height = 1.
 */
export function squash(k: number): [number, number] {
  const sy = Math.max(0.2, 1 + k);
  return [1 / Math.sqrt(sy), sy];
}

/** Stretch for a walker: a step bounce while moving, a deep squash while stunned. */
export function walkerStretch(t: number, moving: boolean, stunned: boolean, phase = 0): number {
  if (stunned) return -0.35;
  return moving ? 0.08 * Math.sin(t * 14 + phase) : 0.02 * Math.sin(t * 2.5 + phase);
}

/** Vertical hop of a walker's root while moving (never below the floor). */
export function stepHop(t: number, moving: boolean, phase = 0): number {
  return moving ? 0.05 * Math.abs(Math.sin(t * 7 + phase)) : 0;
}

/** Tallow's wing angle: about 10 flaps a second, ±0.9 rad. */
export function wingAngle(t: number, hz = 10, phase = 0): number {
  return 0.9 * Math.sin(TAU * hz * t + phase);
}

/** Tallow's hover height: about 0.55 cells with a slow drift. */
export function hoverY(t: number, phase = 0): number {
  return 0.55 + 0.05 * Math.sin(t * 1.7 + phase);
}

/** Wick's flame: a flicker by scale only (never by colour). */
export function flameFlicker(t: number, phase = 0): number {
  return 1 + 0.12 * Math.sin(t * 23 + phase) + 0.06 * Math.sin(t * 37 + phase * 2);
}

/** Wick's flame leans against travel: returns [rotation x, rotation z] in model space, radians. */
export function flameLean(moving: boolean): [number, number] {
  // The model faces its travel, so "against travel" is always backwards (-z): a positive tilt about x.
  return moving ? [-0.35, 0] : [0, 0];
}

/** Ease-out with a small overshoot, 0 -> 1 over [0, 1]. */
function easeOutBack(x: number): number {
  const c = 1.4;
  const u = Math.min(1, Math.max(0, x)) - 1;
  return 1 + (c + 1) * u * u * u + c * u * u;
}

/** How far a Shade has risen out of its puddle, `age` seconds after it appeared (0 -> 1 in 0.7 s). */
export function shadeRise(age: number): number {
  return age <= 0 ? 0 : easeOutBack(age / 0.7);
}

/** A Shade's breathing wobble (the stretch k for squash()); sated Shades breathe slower. */
export function shadeBreath(t: number, sated: boolean, phase = 0): number {
  return (sated ? 0.04 : 0.07) * Math.sin(t * (sated ? 1.4 : 2.6) + phase);
}

/** The pale ripple ring around a Shade: radius scale and brightness, repeating every 1.6 s. */
export function ripple(t: number, phase = 0): { scale: number; brightness: number } {
  const u = (((t + phase) / 1.6) % 1 + 1) % 1;
  return { scale: 0.75 + 0.75 * u, brightness: 0.55 * (1 - u) };
}
