/**
 * Opt-in data sharing (GAME_PLAN.md §5.6). Off by default.
 * The anonymous id is created only when a player opts in and is deleted when they opt out.
 * Everything lives in this browser's localStorage.
 */

import type { RunRecord } from "./record";

const CONSENT_KEY = "lanternfall.shareRuns";
const ANON_KEY = "lanternfall.anonId";

/** Set at build time (Cloudflare Pages env var). Without it, nothing is ever sent. */
export const RUNS_ENDPOINT = process.env.NEXT_PUBLIC_RUNS_ENDPOINT ?? "";

function storage(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null; // storage blocked: behave as "not opted in"
  }
}

export function getConsent(): boolean {
  return storage()?.getItem(CONSENT_KEY) === "yes";
}

export function setConsent(yes: boolean): void {
  const s = storage();
  if (!s) return;
  if (yes) {
    s.setItem(CONSENT_KEY, "yes");
    if (!s.getItem(ANON_KEY)) s.setItem(ANON_KEY, crypto.randomUUID());
  } else {
    s.removeItem(CONSENT_KEY);
    s.removeItem(ANON_KEY);
  }
}

export function getAnonId(): string | null {
  return getConsent() ? storage()?.getItem(ANON_KEY) ?? null : null;
}

export type UploadStatus = "not-opted-in" | "no-endpoint" | "sent" | "failed";

export async function uploadRun(makeRecord: (anonId: string) => RunRecord): Promise<UploadStatus> {
  const anonId = getAnonId();
  if (!anonId) return "not-opted-in";
  if (!RUNS_ENDPOINT) return "no-endpoint";
  try {
    const res = await fetch(`${RUNS_ENDPOINT.replace(/\/$/, "")}/runs`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(makeRecord(anonId)),
      keepalive: true,
    });
    return res.ok ? "sent" : "failed";
  } catch {
    return "failed";
  }
}
