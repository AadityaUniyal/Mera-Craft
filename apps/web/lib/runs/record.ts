/**
 * Run records: what an opted-in player's night looks like when shared.
 * Only the map seed, mode, brain id, the two action sequences and scores, and
 * a random anonymous id. No name, email, IP, device or timing data.
 * Actions are stored as digit strings ("0".."5"), one character per tick.
 */

import { ScriptedBrain, RandomBrain, type Brain } from "../sim/brains";
import { N_ACTIONS, SPEC, Sim } from "../sim/sim";

export const RECORD_VERSION = 1;

export interface RunRecord {
  v: number;
  spec: string;
  seed: number;
  mode: "race" | "coop";
  agentBrain: string;
  human: string;
  agent: string;
  humanScore: number;
  agentScore: number;
  anonId: string;
}

export function buildRunRecord(p: {
  seed: number;
  mode: "race" | "coop";
  agentBrain: string;
  humanActions: number[];
  agentActions: number[];
  humanScore: number;
  agentScore: number;
  anonId: string;
}): RunRecord {
  return {
    v: RECORD_VERSION,
    spec: SPEC.version,
    seed: p.seed,
    mode: p.mode,
    agentBrain: p.agentBrain,
    human: p.humanActions.join(""),
    agent: p.agentActions.join(""),
    humanScore: p.humanScore,
    agentScore: p.agentScore,
    anonId: p.anonId,
  };
}

const ANON_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const ACTIONS = new RegExp(`^[0-${N_ACTIONS - 1}]*$`);
const KNOWN_BRAINS = new Set(["scripted@1"]);

/** Cheap structural validation (safe to run in a Cloudflare Worker within its CPU limit). */
export function validateRunRecord(x: unknown): { ok: true; run: RunRecord } | { ok: false; error: string } {
  if (typeof x !== "object" || x === null) return { ok: false, error: "not an object" };
  const r = x as Record<string, unknown>;
  const keys = ["v", "spec", "seed", "mode", "agentBrain", "human", "agent", "humanScore", "agentScore", "anonId"];
  const extra = Object.keys(r).filter((k) => !keys.includes(k));
  if (extra.length) return { ok: false, error: `unexpected fields: ${extra.join(",")}` };
  if (r.v !== RECORD_VERSION) return { ok: false, error: "unsupported record version" };
  if (r.spec !== SPEC.version) return { ok: false, error: "spec version mismatch" };
  if (!Number.isInteger(r.seed) || (r.seed as number) < 0 || (r.seed as number) > 2_000_000_000) {
    return { ok: false, error: "bad seed" };
  }
  if (r.mode !== "race" && r.mode !== "coop") return { ok: false, error: "bad mode" };
  if (typeof r.agentBrain !== "string" || !KNOWN_BRAINS.has(r.agentBrain)) return { ok: false, error: "unknown brain" };
  for (const k of ["human", "agent"] as const) {
    const s = r[k];
    if (typeof s !== "string" || s.length !== SPEC.ticks_per_night || !ACTIONS.test(s)) {
      return { ok: false, error: `bad ${k} actions (a full night of ${SPEC.ticks_per_night} ticks is required)` };
    }
  }
  for (const k of ["humanScore", "agentScore"] as const) {
    const n = r[k];
    if (!Number.isInteger(n) || (n as number) < 0 || (n as number) > 10_000) return { ok: false, error: `bad ${k}` };
  }
  if (typeof r.anonId !== "string" || !ANON_ID.test(r.anonId)) return { ok: false, error: "bad anonId" };
  return { ok: true, run: r as unknown as RunRecord };
}

function brainFor(id: string, seed: number): Brain {
  if (id === "scripted@1") return new ScriptedBrain(seed, 1);
  if (id === "random@1") return new RandomBrain(seed, 1);
  throw new Error(`no brain for ${id}`);
}

/**
 * Full verification by re-simulation: the recorded human actions are replayed,
 * the agent brain must choose exactly the recorded agent actions, and the final
 * scores must match. Used by the offline data pipeline and tests, not the Worker.
 */
export function replayRunRecord(run: RunRecord): { ok: true } | { ok: false; error: string } {
  const sim = new Sim(run.seed, run.mode === "coop");
  const agent = brainFor(run.agentBrain, run.seed);
  for (let t = 0; t < run.human.length; t++) {
    const a = agent.act(sim, 1);
    if (a !== Number(run.agent[t])) return { ok: false, error: `agent action differs at tick ${t}` };
    sim.step([Number(run.human[t]), a]);
  }
  if (!sim.done) return { ok: false, error: "run ended before dawn" };
  const human = sim.teamScore(sim.lighters[0].team);
  const agentScore = sim.teamScore(sim.lighters[1].team);
  if (human !== run.humanScore || agentScore !== run.agentScore) return { ok: false, error: "scores do not reproduce" };
  return { ok: true };
}
