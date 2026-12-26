/**
 * Run-logging endpoint (GAME_PLAN.md §5.6). Platform-free so it can be unit-tested:
 * index.ts wires it to the Cloudflare Worker runtime.
 *
 * POST /runs   validate a RunRecord and store it (no IP or user agent is stored)
 * GET  /stats  number of stored runs
 *
 * The Worker only does cheap structural checks. Full re-simulation of every run
 * (replayRunRecord) happens offline before any run is used for training.
 */

import { validateRunRecord } from "../../apps/web/lib/runs/record";

/** The small part of the D1 API this handler uses. */
export interface D1Like {
  prepare(sql: string): {
    bind(...values: unknown[]): {
      run(): Promise<{ meta?: { changes?: number } }>;
      first<T = Record<string, unknown>>(): Promise<T | null>;
    };
  };
}

export interface Env {
  DB: D1Like;
  ALLOWED_ORIGIN: string;
}

export const MAX_BODY_BYTES = 8 * 1024;
export const MAX_RUNS_PER_ID_PER_DAY = 60;

function cors(env: Env): Record<string, string> {
  return {
    "access-control-allow-origin": env.ALLOWED_ORIGIN,
    "access-control-allow-methods": "POST, GET, OPTIONS",
    "access-control-allow-headers": "content-type",
    "access-control-max-age": "86400",
    vary: "Origin",
  };
}

function json(env: Env, status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...cors(env) },
  });
}

export async function handle(req: Request, env: Env, now = new Date()): Promise<Response> {
  const url = new URL(req.url);
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors(env) });

  if (url.pathname === "/stats" && req.method === "GET") {
    const row = await env.DB.prepare("SELECT COUNT(*) AS n FROM runs").bind().first<{ n: number }>();
    return json(env, 200, { runs: row?.n ?? 0 });
  }

  if (url.pathname !== "/runs") return json(env, 404, { error: "not found" });
  if (req.method !== "POST") return json(env, 405, { error: "method not allowed" });

  const origin = req.headers.get("origin");
  if (origin !== env.ALLOWED_ORIGIN) return json(env, 403, { error: "origin not allowed" });
  if (!(req.headers.get("content-type") ?? "").startsWith("application/json")) {
    return json(env, 415, { error: "expected application/json" });
  }
  const declared = Number(req.headers.get("content-length") ?? "0");
  if (declared > MAX_BODY_BYTES) return json(env, 413, { error: "body too large" });

  const text = await req.text();
  if (new TextEncoder().encode(text).length > MAX_BODY_BYTES) return json(env, 413, { error: "body too large" });

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return json(env, 400, { error: "invalid JSON" });
  }
  const v = validateRunRecord(parsed);
  if (!v.ok) return json(env, 400, { error: v.error });
  const r = v.run;

  const since = new Date(now.getTime() - 24 * 3600 * 1000).toISOString();
  const recent = await env.DB.prepare("SELECT COUNT(*) AS n FROM runs WHERE anon_id = ? AND received_at > ?")
    .bind(r.anonId, since)
    .first<{ n: number }>();
  if ((recent?.n ?? 0) >= MAX_RUNS_PER_ID_PER_DAY) return json(env, 429, { error: "daily limit reached" });

  const res = await env.DB.prepare(
    `INSERT OR IGNORE INTO runs
       (received_at, record_v, spec, seed, mode, agent_brain, human, agent, human_score, agent_score, anon_id, shade_brain)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(now.toISOString(), r.v, r.spec, r.seed, r.mode, r.agentBrain, r.human, r.agent, r.humanScore, r.agentScore, r.anonId, r.shadeBrain ?? null)
    .run();
  const stored = (res.meta?.changes ?? 0) > 0;
  return json(env, stored ? 201 : 200, { stored, duplicate: !stored });
}
