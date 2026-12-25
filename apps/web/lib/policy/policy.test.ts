/**
 * PolicyNet torch <-> TypeScript parity. Golden files come from
 * training/scripts/make_golden_policy.py: a seeded net with perturbed biases
 * (weights.json) and observations from real v2 sims with torch outputs (cases.json).
 */

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { N_CH, OBS_DIM, P, forward, greedyAction, loadPolicy, sampleAction, type PolicyDoc } from "./net";

const GOLDEN = resolve(__dirname, "../../../../shared/golden/policy");
const load = (name: string) => JSON.parse(readFileSync(resolve(GOLDEN, name), "utf-8"));

interface Case {
  seed: number;
  districts: number;
  tick: number;
  role: string;
  idx: number;
  obs: string;
  logits32: number[];
  value32: number;
  logits64: number[];
  value64: number;
  greedy: number;
}

const weights = load("weights.json") as PolicyDoc;
const cases = (load("cases.json") as { cases: Case[] }).cases;
const TOL = 1e-4;

const decodeObs = (b64: string): Float32Array => {
  const buf = Buffer.from(b64, "base64");
  const out = new Float32Array(buf.length / 4);
  for (let i = 0; i < out.length; i++) out[i] = buf.readFloatLE(i * 4);
  return out;
};
const obsList = cases.map((c) => decodeObs(c.obs));
const clone = (): PolicyDoc => JSON.parse(JSON.stringify(weights)) as PolicyDoc;

describe("policy net parity with torch", () => {
  const net = loadPolicy(weights);

  it(`reproduces ${cases.length} golden cases (float64 torch, tol ${TOL})`, () => {
    expect(cases.length).toBeGreaterThanOrEqual(16);
    let err64 = 0;
    let err32 = 0;
    for (let k = 0; k < cases.length; k++) {
      const c = cases[k];
      expect(obsList[k].length).toBe(OBS_DIM);
      const { logits, value } = forward(net, obsList[k]);
      for (let i = 0; i < logits.length; i++) {
        err64 = Math.max(err64, Math.abs(logits[i] - c.logits64[i]));
        err32 = Math.max(err32, Math.abs(logits[i] - c.logits32[i]));
      }
      err64 = Math.max(err64, Math.abs(value - c.value64));
      err32 = Math.max(err32, Math.abs(value - c.value32));
      expect(greedyAction(logits)).toBe(c.greedy);
      expect(c.greedy).toBe(greedyAction(c.logits64));
    }
    console.log(`policy parity: max abs error vs torch float64 ${err64.toExponential(3)}, vs torch float32 ${err32.toExponential(3)}`);
    expect(err64).toBeLessThan(TOL);
  });

  it("fails the golden parity check when one fixed conv1 weight is changed", () => {
    const obs = obsList[0];
    // Fixed weight: out channel 0, centre tap, of the input channel with the most mass in case 0's patch
    // (an all-zero input plane would make any of its weights irrelevant for this case).
    let ch = 0;
    let best = -1;
    for (let c = 0; c < N_CH; c++) {
      let mass = 0;
      for (let k = 0; k < P * P; k++) mass += Math.abs(obs[c * P * P + k]);
      if (mass > best) [best, ch] = [mass, c];
    }
    const idx = ((0 * N_CH + ch) * 3 + 1) * 3 + 1; // torch layout [out, in, kh, kw]
    // Edit the float32 in the weight file itself (forward() uses layouts derived at load time).
    const doc = clone();
    const bytes = Buffer.from(doc.tensors["conv1.weight"].data, "base64");
    bytes.writeFloatLE(bytes.readFloatLE(idx * 4) + 0.5, idx * 4);
    doc.tensors["conv1.weight"].data = bytes.toString("base64");
    const mutated = loadPolicy(doc);
    const { logits } = forward(mutated, obs);
    // The same error measure the parity test asserts on must now exceed its tolerance.
    const err = Math.max(...Array.from(logits, (v, a) => Math.abs(v - cases[0].logits64[a])));
    console.log(`policy mutation: conv1.weight[${idx}] (+0.5) -> parity error ${err.toExponential(3)}`);
    expect(err).toBeGreaterThan(TOL);
  });

  it("rejects inherited Object.prototype names as tensors", () => {
    for (const name of ["constructor", "toString", "hasOwnProperty", "__proto__"]) {
      const doc = clone();
      Object.defineProperty(doc.tensors, name, { value: { shape: [1], data: "AAAAAA==" }, enumerable: true });
      expect(() => loadPolicy(doc)).toThrow(/unexpected tensor/);
    }
  });
});

describe("policy loader validation", () => {
  it("rejects a wrong arch", () => {
    const doc = clone();
    doc.arch = "conv3-fc2-v9";
    expect(() => loadPolicy(doc)).toThrow(/arch/);
  });
  it("rejects a wrong format, version or obs_dim", () => {
    expect(() => loadPolicy({ ...clone(), format: "other" })).toThrow(/format/);
    expect(() => loadPolicy({ ...clone(), version: 2 })).toThrow(/version/);
    expect(() => loadPolicy({ ...clone(), obs_dim: 2206 })).toThrow(/obs_dim/);
    expect(() => loadPolicy(null)).toThrow();
  });
  it("rejects a missing tensor", () => {
    const doc = clone();
    delete doc.tensors["v.bias"];
    expect(() => loadPolicy(doc)).toThrow(/v\.bias/);
  });
  it("rejects a wrong shape", () => {
    const doc = clone();
    doc.tensors["fc.weight"].shape = [256, 1180];
    expect(() => loadPolicy(doc)).toThrow(/fc\.weight/);
  });
  it("rejects data that does not match the shape", () => {
    const doc = clone();
    doc.tensors["pi.bias"].data = doc.tensors["v.bias"].data;
    expect(() => loadPolicy(doc)).toThrow(/pi\.bias/);
  });
  it("rejects an obs of the wrong length", () => {
    expect(() => forward(loadPolicy(weights), new Float32Array(OBS_DIM - 1))).toThrow(/obs/);
  });
  it("rejects an action count that is neither 8 (lighter) nor 5 (Shade)", () => {
    expect(() => loadPolicy({ ...clone(), n_actions: 6 })).toThrow(/n_actions/);
    // n_actions 5 with an 8-row pi head is a shape mismatch, not a silent truncation
    expect(() => loadPolicy({ ...clone(), n_actions: 5 })).toThrow(/pi\.weight/);
  });
});

describe("Shade nets (5 actions)", () => {
  // Each pi row is independent, so keeping the first 5 rows of the golden lighter net must give
  // exactly its first 5 logits (and the same value) on every golden observation.
  const shadeDoc = (): PolicyDoc => {
    const doc = clone();
    doc.n_actions = 5;
    const rows = (name: "pi.weight" | "pi.bias", perRow: number) => {
      const bytes = Buffer.from(doc.tensors[name].data, "base64").subarray(0, 5 * perRow * 4);
      doc.tensors[name] = { shape: perRow === 1 ? [5] : [5, perRow], data: Buffer.from(bytes).toString("base64") };
    };
    rows("pi.weight", 256);
    rows("pi.bias", 1);
    return doc;
  };
  it("loads and matches the first 5 lighter logits exactly", () => {
    const full = loadPolicy(weights);
    const shade = loadPolicy(shadeDoc());
    expect(shade.nActions).toBe(5);
    for (const obs of obsList) {
      const a = forward(full, obs);
      const b = forward(shade, obs);
      expect(b.logits.length).toBe(5);
      expect(Array.from(b.logits)).toEqual(Array.from(a.logits.subarray(0, 5)));
      expect(b.value).toBe(a.value);
    }
  });
});

describe("action helpers", () => {
  it("greedyAction breaks ties to the lowest index", () => {
    expect(greedyAction([0, 2, 2, 1])).toBe(1);
    expect(greedyAction([5, 5])).toBe(0);
  });
  it("sampleAction follows the softmax CDF", () => {
    const logits = [0, Math.log(3), -Infinity, 0]; // probs 0.2, 0.6, 0, 0.2
    expect(sampleAction(logits, 0)).toBe(0);
    expect(sampleAction(logits, 0.19)).toBe(0);
    expect(sampleAction(logits, 0.21)).toBe(1);
    expect(sampleAction(logits, 0.79)).toBe(1);
    expect(sampleAction(logits, 0.81)).toBe(3);
    expect(sampleAction(logits, 1)).toBe(3); // edge: never returns the zero-probability action
    const counts = [0, 0, 0, 0];
    for (let i = 0; i < 1000; i++) counts[sampleAction(logits, (i + 0.5) / 1000)]++;
    expect(counts).toEqual([200, 600, 0, 200]);
  });
});

describe("policy net timing", () => {
  it("runs 200 forwards", () => {
    const net = loadPolicy(weights);
    for (let i = 0; i < 20; i++) forward(net, obsList[i % obsList.length]); // warm-up
    const n = 200;
    const t0 = performance.now();
    for (let i = 0; i < n; i++) forward(net, obsList[i % obsList.length]);
    const ms = (performance.now() - t0) / n;
    console.log(`policy forward: ${ms.toFixed(3)} ms/forward over ${n} runs`);
    expect(ms).toBeLessThan(50);
  });
});
