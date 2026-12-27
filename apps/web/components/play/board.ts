/** Shared scene helpers for /play: palette, board coordinates and unit interpolation. */

import { useMemo } from "react";
import type { Pos, ViewSession } from "@/lib/game/session";
import { ROOF } from "@/lib/sim2/sim";

export const C = {
  night: "#1B1838",
  floor: "#4a4468",
  floorAlt: "#433d5f",
  roof: "#5b4f7a",
  bridge: "#8a6248",
  block: "#5A8F6A",
  water: "#1F5C63",
  void: "#0D0B14",
  ramp: "#7a6a9a",
  keeper: "#FFB347",
  /** A second person in a room (lighter 1), instead of Tallow or Wick. */
  keeper2: "#C58CFF",
  tallow: "#63E6D2",
  wick: "#FF7A3D",
  unowned: "#7d7896",
  shade: "#0D0B14",
  eye: "#E8E6FF",
  haze: "#E58FA0",
  snuff: "#9b7bd4",
  fence: "#c9a227",
  smoke: "#b8b4cc",
};


export const ROOF_Y = 0.9;
export const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

export function makeBoard(size: number, height: number[][]) {
  const off = (size - 1) / 2;
  const baseY = (x: number, y: number) => {
    const xi = Math.max(0, Math.min(size - 1, Math.round(x)));
    const yi = Math.max(0, Math.min(size - 1, Math.round(y)));
    return height[yi][xi] >= ROOF ? ROOF_Y : 0;
  };
  return { size, off, wx: (x: number) => x - off, wz: (y: number) => y - off, baseY };
}
export type Board = ReturnType<typeof makeBoard>;

export function useBoard(session: ViewSession): Board {
  const { size, height } = session.sim;
  return useMemo(() => makeBoard(size, height), [size, height]);
}

export function interp(prev: Pos | null | undefined, cur: Pos, alpha: number): [number, number] {
  if (!prev) return [cur.x, cur.y];
  return [lerp(prev.x, cur.x, alpha), lerp(prev.y, cur.y, alpha)];
}

/** Height of a unit moving between two cells: ramps blend, other moves step at the midpoint. */
export function unitY(board: Board, prev: Pos | null | undefined, cur: Pos, alpha: number): number {
  const to = board.baseY(cur.x, cur.y);
  if (!prev) return to;
  const from = board.baseY(prev.x, prev.y);
  return from === to ? to : lerp(from, to, alpha);
}
