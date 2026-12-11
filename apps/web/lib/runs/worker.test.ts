import { describe, expect, it } from "vitest";
import { handle, MAX_RUNS_PER_ID_PER_DAY, type D1Like, type Env } from "../../../../worker/src/handler";
import { GameSession } from "../game/session";
import { Rng } from "../sim/sim";

const ORIGIN = "https://lanternfall.example";
const ANON = "123e4567-e89b-42d3-a456-426614174000";

/** In-memory stand-in for the three statements the handler runs. */
function fakeD1() {
  const rows: { anon: string; at: string; key: string }[] = [];
  const db: D1Like = {
    prepare(sql: string) {
      return {
        bind(...v: unknown[]) {
          return {
            async run() {
              // INSERT OR IGNORE ... (received_at, v, spec, seed, mode, brain, human, agent, hs, as, anon)
              const key = [v[10], v[3], v[4], v[6]].join("|");
              if (rows.some((r) => r.key === key)) return { meta: { changes: 0 } };
              rows.push({ anon: String(v[10]), at: String(v[0]), key });
              return { meta: { changes: 1 } };
            },
            async first<T>() {
              if (sql.includes("WHERE anon_id")) {
                return { n: rows.filter((r) => r.anon === v[0] && r.at > String(v[1])).length } as T;
              }
              return { n: rows.length } as T;
            },
          };
        },
      };
    },
  };
  return { db, rows };
}

function record(seed = 40) {
  const s = new GameSession(seed, "race");
  const rng = new Rng(seed);
  while (!s.done) s.tick(rng.int(6));
  return s.toRecord(ANON);
}

const post = (body: string, headers: Record<string, string> = {}) =>
  new Request("https://runs.example/runs", {
    method: "POST",
    headers: { origin: ORIGIN, "content-type": "application/json", ...headers },
    body,
  });

describe("run-logging worker", () => {
  const setup = () => {
    const d = fakeD1();
    const env: Env = { DB: d.db, ALLOWED_ORIGIN: ORIGIN };
    return { ...d, env };
  };

  it("stores a valid run once and ignores the duplicate", async () => {
    const { env, rows } = setup();
    const body = JSON.stringify(record());
    const first = await handle(post(body), env);
    expect(first.status).toBe(201);
    expect(first.headers.get("access-control-allow-origin")).toBe(ORIGIN);
    const second = await handle(post(body), env);
    expect(second.status).toBe(200);
    expect(await second.json()).toEqual({ stored: false, duplicate: true });
    expect(rows).toHaveLength(1);
  });

  it("refuses other origins, wrong content type, bad JSON and invalid records", async () => {
    const { env, rows } = setup();
    const body = JSON.stringify(record());
    expect((await handle(post(body, { origin: "https://evil.example" }), env)).status).toBe(403);
    expect((await handle(post(body, { "content-type": "text/plain" }), env)).status).toBe(415);
    expect((await handle(post("{not json"), env)).status).toBe(400);
    const res = await handle(post(JSON.stringify({ ...record(), email: "x@y.z" })), env);
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "unexpected fields: email" });
    expect(rows).toHaveLength(0);
  });

  it("refuses bodies over 8 KB", async () => {
    const { env } = setup();
    expect((await handle(post("x".repeat(9000)), env)).status).toBe(413);
  });

  it("enforces the per-id daily cap", async () => {
    const { env, rows } = setup();
    const now = new Date("2026-12-11T12:00:00Z");
    for (let i = 0; i < MAX_RUNS_PER_ID_PER_DAY; i++) rows.push({ anon: ANON, at: now.toISOString(), key: `k${i}` });
    expect((await handle(post(JSON.stringify(record())), env, now)).status).toBe(429);
  });

  it("answers preflight, stats, and unknown routes", async () => {
    const { env } = setup();
    expect((await handle(new Request("https://runs.example/runs", { method: "OPTIONS" }), env)).status).toBe(204);
    const stats = await handle(new Request("https://runs.example/stats"), env);
    expect(await stats.json()).toEqual({ runs: 0 });
    expect((await handle(new Request("https://runs.example/runs"), env)).status).toBe(405);
    expect((await handle(new Request("https://runs.example/admin"), env)).status).toBe(404);
  });
});
