/**
 * Run records: what an opted-in player's night looks like when shared.
 * Only the map seed, mode, brain id, the two action sequences and scores, and
 * a random anonymous id. No name, email, IP, device or timing data.
 * Actions are stored as digit strings, one character per tick.
 *
 * Versions (old records stay valid, and they are never mixed, because `v` and `spec` are stored):
 * - v1: sim v1 (24×24 market), actions "0".."5", agent "scripted@1" or "random@1".
 * - v2: sim v2, one district of type PLAY_LAYOUT ("canal"), actions "0".."7"
 *   (stay, N, S, E, W, interact, use tool, ping), agent "scripted-v2@1" or a shipped
 *   trained brain named in public/models/manifest.json (e.g. "tallow-ppo@2c6908d7"). The Shades
 *   are the scripted team.
 * - v3: v2 plus `shadeBrain`: "scripted-shades@1" or the shipped trained Shades
 *   (e.g. "shades-ppo@30775b76"), whose random stream is seeded from the map seed.
 */

import { ScriptedBrain, RandomBrain, type Brain } from "../sim/brains";
import { N_ACTIONS as N_ACTIONS_V1, SPEC as SPEC_V1, Sim as SimV1 } from "../sim/sim";
import { KNOWN_SHADE_BRAINS, KNOWN_V2_BRAINS, SCRIPTED_BRAIN, SCRIPTED_SHADES, type AgentBrain, type ShadeBrain } from "../game/agents";
import { Cast } from "../sim2/brains";
import { N_LIGHTER_ACTIONS, SPEC as SPEC_V2 } from "../sim2/sim";
import { newPlaySim } from "../game/play";

export const RECORD_VERSION = 3;

export interface RunRecord {
  v: number;
  spec: string;
  seed: number;
  mode: "race" | "coop";
  agentBrain: string;
  /** v3 and later. */
  shadeBrain?: string;
  human: string;
  agent: string;
  humanScore: number;
  agentScore: number;
  anonId: string;
}

interface VersionRules {
  spec: string;
  ticks: number;
  actions: RegExp;
  brains: Set<string>;
  /** Present when the record names its Shade brain. */
  shadeBrains?: Set<string>;
}

const RULES: Record<number, VersionRules> = {
  1: {
    spec: SPEC_V1.version,
    ticks: SPEC_V1.ticks_per_night,
    actions: new RegExp(`^[0-${N_ACTIONS_V1 - 1}]*$`),
    brains: new Set(["scripted@1"]),
  },
  2: {
    spec: SPEC_V2.version,
    ticks: SPEC_V2.ticks_per_night,
    actions: new RegExp(`^[0-${N_LIGHTER_ACTIONS - 1}]*$`),
    brains: new Set(KNOWN_V2_BRAINS),
  },
  3: {
    spec: SPEC_V2.version,
    ticks: SPEC_V2.ticks_per_night,
    actions: new RegExp(`^[0-${N_LIGHTER_ACTIONS - 1}]*$`),
    brains: new Set(KNOWN_V2_BRAINS),
    shadeBrains: new Set(KNOWN_SHADE_BRAINS),
  },
};

export function buildRunRecord(p: {
  seed: number;
  mode: "race" | "coop";
  agentBrain: string;
  shadeBrain: string;
  humanActions: number[];
  agentActions: number[];
  humanScore: number;
  agentScore: number;
  anonId: string;
}): RunRecord {
  return {
    v: RECORD_VERSION,
    spec: RULES[RECORD_VERSION].spec,
    seed: p.seed,
    mode: p.mode,
    agentBrain: p.agentBrain,
    shadeBrain: p.shadeBrain,
    human: p.humanActions.join(""),
    agent: p.agentActions.join(""),
    humanScore: p.humanScore,
    agentScore: p.agentScore,
    anonId: p.anonId,
  };
}

const ANON_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Cheap structural validation (safe to run in a Cloudflare Worker within its CPU limit). */
export function validateRunRecord(x: unknown): { ok: true; run: RunRecord } | { ok: false; error: string } {
  if (typeof x !== "object" || x === null) return { ok: false, error: "not an object" };
  const r = x as Record<string, unknown>;
  const rules = typeof r.v === "number" ? RULES[r.v] : undefined;
  const keys = ["v", "spec", "seed", "mode", "agentBrain", "human", "agent", "humanScore", "agentScore", "anonId"];
  if (rules?.shadeBrains) keys.push("shadeBrain");
  const extra = Object.keys(r).filter((k) => !keys.includes(k));
  if (extra.length) return { ok: false, error: `unexpected fields: ${extra.join(",")}` };
  if (!rules) return { ok: false, error: "unsupported record version" };
  if (r.spec !== rules.spec) return { ok: false, error: "spec version mismatch" };
  if (!Number.isInteger(r.seed) || (r.seed as number) < 0 || (r.seed as number) > 2_000_000_000) {
    return { ok: false, error: "bad seed" };
  }
  if (r.mode !== "race" && r.mode !== "coop") return { ok: false, error: "bad mode" };
  if (typeof r.agentBrain !== "string" || !rules.brains.has(r.agentBrain)) return { ok: false, error: "unknown brain" };
  if (rules.shadeBrains && (typeof r.shadeBrain !== "string" || !rules.shadeBrains.has(r.shadeBrain))) {
    return { ok: false, error: "unknown shade brain" };
  }
  for (const k of ["human", "agent"] as const) {
    const s = r[k];
    if (typeof s !== "string" || s.length !== rules.ticks || !rules.actions.test(s)) {
      return { ok: false, error: `bad ${k} actions (a full night of ${rules.ticks} ticks is required)` };
    }
  }
  for (const k of ["humanScore", "agentScore"] as const) {
    const n = r[k];
    if (!Number.isInteger(n) || (n as number) < 0 || (n as number) > 10_000) return { ok: false, error: `bad ${k}` };
  }
  if (typeof r.anonId !== "string" || !ANON_ID.test(r.anonId)) return { ok: false, error: "bad anonId" };
  return { ok: true, run: r as unknown as RunRecord };
}

function brainForV1(id: string, seed: number): Brain {
  if (id === "scripted@1") return new ScriptedBrain(seed, 1);
  if (id === "random@1") return new RandomBrain(seed, 1);
  throw new Error(`no brain for ${id}`);
}

type Replay = { ok: true } | { ok: false; error: string };

function replayV1(run: RunRecord): Replay {
  const sim = new SimV1(run.seed, run.mode === "coop");
  const agent = brainForV1(run.agentBrain, run.seed);
  for (let t = 0; t < run.human.length; t++) {
    const a = agent.act(sim, 1);
    if (a !== Number(run.agent[t])) return { ok: false, error: `agent action differs at tick ${t}` };
    sim.step([Number(run.human[t]), a]);
  }
  if (!sim.done) return { ok: false, error: "run ended before dawn" };
  return checkScores(run, sim.teamScore(sim.lighters[0].team), sim.teamScore(sim.lighters[1].team));
}

function replayV2(run: RunRecord, opts: ReplayOptions): Replay {
  const brain = run.agentBrain === SCRIPTED_BRAIN.id ? SCRIPTED_BRAIN : opts.brains?.(run.agentBrain);
  if (!brain || brain.id !== run.agentBrain) return { ok: false, error: `no brain for ${run.agentBrain}` };
  const shadeId = run.shadeBrain ?? SCRIPTED_SHADES.id; // v2 records: the scripted team
  const shadeBrain = shadeId === SCRIPTED_SHADES.id ? SCRIPTED_SHADES : opts.shadeBrains?.(shadeId, run.seed);
  if (!shadeBrain || shadeBrain.id !== shadeId) return { ok: false, error: `no shade brain for ${shadeId}` };
  const sim = newPlaySim(run.seed, run.mode);
  const cast = new Cast(sim, run.seed);
  for (let t = 0; t < run.human.length; t++) {
    const over = new Map([[0, Number(run.human[t])]]);
    const agent = brain.act(sim);
    if (agent !== null) over.set(1, agent);
    const a = cast.actions(sim, over);
    if (a.lighters[1] !== Number(run.agent[t])) return { ok: false, error: `agent action differs at tick ${t}` };
    sim.step(a.lighters, shadeBrain.act(sim) ?? a.shades, a.thief, a.merchant);
  }
  if (!sim.done) return { ok: false, error: "run ended before dawn" };
  return checkScores(run, sim.teamScore(sim.lighters[0].team), sim.teamScore(sim.lighters[1].team));
}

function checkScores(run: RunRecord, human: number, agent: number): Replay {
  if (human !== run.humanScore || agent !== run.agentScore) return { ok: false, error: "scores do not reproduce" };
  return { ok: true };
}

export interface ReplayOptions {
  /** Builds a trained brain by id (it needs the weights, so the caller loads them). */
  brains?: (id: string) => AgentBrain | undefined;
  /** Builds a trained Shade brain by id for one night's seed. */
  shadeBrains?: (id: string, seed: number) => ShadeBrain | undefined;
}

/**
 * Full verification by re-simulation: the recorded human actions are replayed,
 * the agent brain must choose exactly the recorded agent actions, and the final
 * scores must match. Used by the offline data pipeline and tests, not the Worker.
 */
export function replayRunRecord(run: RunRecord, opts: ReplayOptions = {}): Replay {
  if (run.v === 1) return replayV1(run);
  if (run.v === 2 || run.v === 3) return replayV2(run, opts);
  return { ok: false, error: "unsupported record version" };
}
