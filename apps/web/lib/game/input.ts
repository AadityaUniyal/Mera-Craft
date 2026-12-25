/**
 * Keyboard input for the play screen. Maps keys to sim v2 lighter actions (env_spec.json
 * "lighter_actions": stay, north, south, east, west, interact, use_tool, ping). North is "up" on screen.
 */

import type { GameSession } from "./session";

export const DIR_KEYS: Record<string, number> = {
  KeyW: 1,
  ArrowUp: 1,
  KeyS: 2,
  ArrowDown: 2,
  KeyD: 3,
  ArrowRight: 3,
  KeyA: 4,
  ArrowLeft: 4,
};
export const INTERACT_KEYS = new Set(["KeyE", "Space", "Enter"]);
export const TOOL_KEYS = new Set(["KeyQ"]);
export const PING_KEYS = new Set(["KeyF"]);
export const PAUSE_KEYS = new Set(["Escape", "KeyP"]);

/** Attaches listeners to window; returns a cleanup function. */
export function bindKeyboard(session: GameSession, onPauseToggle: () => void): () => void {
  const down = (e: KeyboardEvent) => {
    if (e.target instanceof HTMLInputElement || e.target instanceof HTMLButtonElement) {
      if (e.code === "Space" || e.code === "Enter") return; // let buttons and checkboxes work
    }
    if (PAUSE_KEYS.has(e.code)) {
      e.preventDefault();
      if (!e.repeat) onPauseToggle();
      return;
    }
    const dir = DIR_KEYS[e.code];
    if (dir) {
      e.preventDefault();
      session.pressDir(dir);
      return;
    }
    if (INTERACT_KEYS.has(e.code)) {
      e.preventDefault();
      if (!e.repeat) session.queueInteract();
      return;
    }
    if (TOOL_KEYS.has(e.code) || PING_KEYS.has(e.code)) {
      e.preventDefault();
      if (e.repeat) return;
      if (TOOL_KEYS.has(e.code)) session.queueTool();
      else session.queuePing();
    }
  };
  const up = (e: KeyboardEvent) => {
    const dir = DIR_KEYS[e.code];
    if (dir) session.releaseDir(dir);
  };
  const blur = () => {
    session.releaseAll();
    if (!session.paused && !session.done) onPauseToggle();
  };
  const visibility = () => {
    if (document.hidden) blur();
  };
  window.addEventListener("keydown", down);
  window.addEventListener("keyup", up);
  window.addEventListener("blur", blur);
  document.addEventListener("visibilitychange", visibility);
  return () => {
    window.removeEventListener("keydown", down);
    window.removeEventListener("keyup", up);
    window.removeEventListener("blur", blur);
    document.removeEventListener("visibilitychange", visibility);
  };
}
