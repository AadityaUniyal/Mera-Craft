import { describe, expect, it } from "vitest";
import { PALETTE, hexToRgb, hueDelta, rgbToHsl, summarize } from "./look";

describe("colour maths for the tone-mapping probe", () => {
  it("converts hex and HSL correctly", () => {
    expect(hexToRgb("#FFB347")).toEqual([255, 179, 71]);
    expect(rgbToHsl(255, 0, 0)).toEqual({ h: 0, s: 1, l: 0.5 });
    expect(rgbToHsl(0, 255, 0).h).toBeCloseTo(120);
    expect(rgbToHsl(0, 0, 255).h).toBeCloseTo(240);
    expect(rgbToHsl(128, 128, 128).s).toBe(0);
    expect(rgbToHsl(...hexToRgb(PALETTE.ember)).h).toBeCloseTo(35.2, 1);
  });

  it("measures hue distance the short way round", () => {
    expect(hueDelta(350, 10)).toBe(20);
    expect(hueDelta(10, 350)).toBe(20);
    expect(hueDelta(0, 180)).toBe(180);
  });

  it("summarizes an unchanged colour as no shift, and white as clipped", () => {
    const same = summarize([{ color: "ember", intensity: 1, out: hexToRgb(PALETTE.ember) }]);
    expect(same.meanHueShift).toBeCloseTo(0);
    expect(same.meanSatRatio).toBeCloseTo(1);
    expect(same.clippedToWhite).toBe(0);
    const white = summarize([{ color: "ember", intensity: 8, out: [255, 255, 255] }]);
    expect(white.clippedToWhite).toBe(1);
    expect(white.meanSatRatio).toBe(0);
    expect(white.meanHueShift).toBe(0); // no hue left to compare
  });
});
