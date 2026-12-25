import { describe, expect, it } from "vitest";
import chars from "../../public/models/characters/characters.stats.json";
import {
  flameFlicker,
  heading,
  hoverY,
  ripple,
  shadeBreath,
  shadeRise,
  squash,
  stepHop,
  turnToward,
  walkerStretch,
  wingAngle,
} from "./motion";

const ts = Array.from({ length: 400 }, (_, i) => i * 0.0137);

describe("procedural character motion", () => {
  it("heading faces the move and keeps the last heading when still", () => {
    expect(heading(0, 1, 2)).toBeCloseTo(0); // south = +z, the authored front
    expect(heading(1, 0, 2)).toBeCloseTo(Math.PI / 2);
    expect(heading(0, -1, 2)).toBeCloseTo(Math.PI);
    expect(heading(0, 0, 2)).toBe(2);
  });

  it("turnToward takes the shorter arc and never overshoots", () => {
    const a = turnToward(3.0, -3.0, 0.01); // across ±π: should increase toward π, not swing back through 0
    expect(a).toBeGreaterThan(3.0);
    expect(turnToward(0, 1, 10)).toBeCloseTo(1);
  });

  it("squash keeps volume", () => {
    for (const k of [-0.5, -0.35, 0, 0.08, 0.3]) {
      const [w, h] = squash(k);
      expect(w * w * h).toBeCloseTo(1, 10);
    }
  });

  it("walkers squash when stunned, bounce gently when moving and never sink below the floor", () => {
    expect(walkerStretch(1, true, true)).toBeLessThan(-0.3);
    for (const t of ts) {
      expect(Math.abs(walkerStretch(t, true, false))).toBeLessThanOrEqual(0.08 + 1e-9);
      expect(stepHop(t, true)).toBeGreaterThanOrEqual(0);
      expect(stepHop(t, false)).toBe(0);
    }
  });

  it("Tallow hovers near 0.55 and flaps at about 10 Hz", () => {
    for (const t of ts) {
      expect(hoverY(t)).toBeGreaterThan(0.49);
      expect(hoverY(t)).toBeLessThan(0.61);
    }
    // count sign changes of the wing angle over one second at 1 ms steps: 2 per flap
    let flips = 0;
    for (let i = 1; i <= 1000; i++) if (Math.sign(wingAngle(i / 1000)) !== Math.sign(wingAngle((i - 1) / 1000))) flips++;
    expect(flips).toBeGreaterThanOrEqual(19);
    expect(flips).toBeLessThanOrEqual(21);
  });

  it("Wick's flame flickers by a small scale only", () => {
    for (const t of ts) {
      expect(flameFlicker(t)).toBeGreaterThan(0.8);
      expect(flameFlicker(t)).toBeLessThan(1.2);
    }
  });

  it("a Shade rises from nothing to full size in 0.7 s with a small overshoot", () => {
    expect(shadeRise(0)).toBe(0);
    expect(shadeRise(0.7)).toBeCloseTo(1);
    expect(shadeRise(5)).toBeCloseTo(1);
    const peak = Math.max(...ts.filter((t) => t < 0.7).map(shadeRise));
    expect(peak).toBeGreaterThan(1);
    expect(peak).toBeLessThan(1.15);
    // sated Shades breathe less
    const amp = (sated: boolean) => Math.max(...ts.map((t) => Math.abs(shadeBreath(t, sated))));
    expect(amp(true)).toBeLessThan(amp(false));
  });

  it("the ripple grows outward and fades as it grows", () => {
    const a = ripple(0.1);
    const b = ripple(1.2);
    expect(b.scale).toBeGreaterThan(a.scale);
    expect(b.brightness).toBeLessThan(a.brightness);
    expect(ripple(-0.3).brightness).toBeGreaterThanOrEqual(0);
  });

  it("characters meet the triangle targets in ART_DIRECTION.md", () => {
    const p = chars.pieces;
    const wings = 4 * p.tallow_wing.triangles;
    expect(p.keeper.triangles + p.keeper_bulb.triangles).toBeLessThanOrEqual(3000);
    expect(p.wick.triangles + p.wick_flame.triangles).toBeLessThanOrEqual(1500);
    expect(p.tallow.triangles + wings).toBeLessThanOrEqual(2000);
    expect(p.shade.triangles + p.shade_eyes.triangles).toBeLessThanOrEqual(1000);
  });
});
