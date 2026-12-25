/**
 * Art-direction constants and the colour maths behind the /art tone-mapping probe.
 * GAME_PLAN.md §6.1: warm lantern light against cool shadow, a colour grade per
 * night phase (amber dusk -> violet -> ink-black before dawn).
 */

export const PALETTE = {
  night: "#1B1838",
  teal: "#1F5C63",
  moss: "#5A8F6A",
  ember: "#FFB347",
  kiln: "#FF7A3D",
  ink: "#0D0B14",
  paleEye: "#E8E6FF",
  tallow: "#63E6D2",
  haze: "#E58FA0",
} as const;

/** Colours that are lit or emissive in play, so tone mapping decides how they read. */
export const PROBE_COLORS = ["ember", "kiln", "tallow", "haze", "paleEye", "moss"] as const;
export type ProbeColor = (typeof PROBE_COLORS)[number];
/** Emissive strengths: 1 is a plain lit surface, 8 is a bulb at full light. */
export const PROBE_INTENSITIES = [1, 2, 4, 8] as const;

export const TONE_MAPPERS = ["aces", "agx", "neutral"] as const;
export type ToneMapperId = (typeof TONE_MAPPERS)[number];
export const TONE_MAPPER_LABEL: Record<ToneMapperId, string> = { aces: "ACES Filmic", agx: "AgX", neutral: "Khronos Neutral" };
/** The Phase 6.3 decision (docs/ART_DIRECTION.md): keeps the hand-painted palette closest, never clips to white. */
export const CHOSEN_TONE_MAPPER: ToneMapperId = "neutral";

export interface Grade {
  label: string;
  background: string;
  fog: string;
  sky: string;
  ground: string;
  hemi: number;
  ambient: number;
  key: string;
  keyIntensity: number;
}

export const PHASES = ["dusk", "violet", "ink"] as const;
export type Phase = (typeof PHASES)[number];
export const GRADES: Record<Phase, Grade> = {
  dusk: { label: "Dusk (amber)", background: "#2e2140", fog: "#3a2742", sky: "#f2a46b", ground: "#2b2742", hemi: 0.9, ambient: 0.25, key: "#ffc999", keyIntensity: 0.9 },
  violet: { label: "Night (violet)", background: PALETTE.night, fog: PALETTE.night, sky: PALETTE.haze, ground: "#2b2742", hemi: 0.7, ambient: 0.2, key: "#c9bfff", keyIntensity: 0.6 },
  // Darkest phase, but the floor and the Shades' domes must still read ("readability before beauty"):
  // a cool fill lifts the shadows without adding a warm light that would compete with the lanterns.
  ink: { label: "Before dawn (ink)", background: PALETTE.ink, fog: PALETTE.ink, sky: "#4a4580", ground: "#1a1628", hemi: 0.6, ambient: 0.18, key: "#7f78b8", keyIntensity: 0.3 },
};

export function hexToRgb(hex: string): [number, number, number] {
  const m = /^#([0-9a-f]{6})$/i.exec(hex);
  if (!m) throw new Error(`bad hex colour ${hex}`);
  const n = parseInt(m[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/** sRGB 0..255 -> hue in degrees [0, 360), saturation and lightness in [0, 1] (HSL). */
export function rgbToHsl(r: number, g: number, b: number): { h: number; s: number; l: number } {
  const [rr, gg, bb] = [r / 255, g / 255, b / 255];
  const max = Math.max(rr, gg, bb);
  const min = Math.min(rr, gg, bb);
  const l = (max + min) / 2;
  const d = max - min;
  if (d === 0) return { h: 0, s: 0, l };
  const s = d / (1 - Math.abs(2 * l - 1));
  let h: number;
  if (max === rr) h = ((gg - bb) / d) % 6;
  else if (max === gg) h = (bb - rr) / d + 2;
  else h = (rr - gg) / d + 4;
  h *= 60;
  if (h < 0) h += 360;
  return { h, s, l };
}

/** Smallest angle between two hues, in degrees (0..180). */
export function hueDelta(a: number, b: number): number {
  const d = Math.abs(a - b) % 360;
  return d > 180 ? 360 - d : d;
}

export interface ProbeSample {
  color: ProbeColor;
  intensity: number;
  out: [number, number, number];
}

export interface ProbeSummary {
  /** Mean |hue shift| in degrees over samples whose source and output both still have a hue. */
  meanHueShift: number;
  /** The same over the two warm lantern colours (ember, kiln) only. */
  warmHueShift: number;
  /** Mean output saturation / source saturation (1 keeps saturation, <1 washes out). */
  meanSatRatio: number;
  /** Fraction of samples whose output is near white (all channels >= 250): the colour is lost. */
  clippedToWhite: number;
}

export function summarize(samples: readonly ProbeSample[]): ProbeSummary {
  const src = (c: ProbeColor) => {
    const [r, g, b] = hexToRgb(PALETTE[c]);
    return rgbToHsl(r, g, b);
  };
  // Outputs that lost their colour (near grey or white) have no hue; clippedToWhite counts them instead.
  const hueRows = samples.filter((s) => src(s.color).s > 0.15 && rgbToHsl(...s.out).s > 0.05 && rgbToHsl(...s.out).l < 0.98);
  const shift = (rows: readonly ProbeSample[]) =>
    rows.length ? rows.reduce((t, s) => t + hueDelta(src(s.color).h, rgbToHsl(...s.out).h), 0) / rows.length : 0;
  const sat = samples.reduce((t, s) => t + rgbToHsl(...s.out).s / Math.max(1e-6, src(s.color).s), 0) / Math.max(1, samples.length);
  const white = samples.filter((s) => s.out.every((v) => v >= 250)).length / Math.max(1, samples.length);
  return {
    meanHueShift: shift(hueRows),
    warmHueShift: shift(hueRows.filter((s) => s.color === "ember" || s.color === "kiln")),
    meanSatRatio: sat,
    clippedToWhite: white,
  };
}
