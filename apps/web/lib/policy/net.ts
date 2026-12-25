/**
 * TypeScript forward pass of the lighter policy network. Mirrors
 * training/lanternfall/v2/model.py (PolicyNet, arch "conv2-fc1-v1"):
 *
 *   patch (18, 11, 11)  [first 2178 obs values, channel-major = torch (C, H, W)]
 *     -> conv1 3x3, 16 ch, stride 1, pad 1 -> ReLU   (16, 11, 11)
 *     -> conv2 3x3, 32 ch, stride 2, pad 1 -> ReLU   (32, 6, 6)
 *     -> flatten (C, H, W)                             1152
 *   concat the 29 extra obs values                     1181
 *     -> fc 256 -> ReLU -> pi: 8 logits, v: 1 value
 *
 * Weights come from export_weights(): JSON, every tensor little-endian float32
 * in base64, in torch memory layout (conv [out, in, kh, kw], linear [out, in]).
 *
 * Numerics: weights and activations are stored as float32 (like torch), but
 * every sum is accumulated in float64 (JS numbers / Float64Array) and rounded to
 * float32 only when an activation is stored. Results therefore track the
 * float64 torch forward (net.double()) to ~1e-7 and torch float32 to ~1e-6;
 * they are not bit-identical to either (summation order also differs).
 *
 * Speed: the observation patch is mostly zeros (~7% non-zero on real sims) and
 * ReLU outputs are sparse too, so conv1, conv2 and fc are computed input-major
 * ("scatter"): each non-zero input adds its weight column into float64
 * accumulators, and zero inputs cost one comparison. For this, loadPolicy keeps
 * transposed copies of those weights ([in, kh, kw, out] and [in, out]) so the
 * innermost loop runs over contiguous output channels.
 */

export const POLICY_FORMAT = "lanternfall-policy";
export const POLICY_VERSION = 1;
export const ARCH = "conv2-fc1-v1";

/** Must match training/lanternfall/v2/obs.py and model.py. */
export const N_CH = 18;
export const P = 11;
export const PATCH_DIM = N_CH * P * P; // 2178
export const OBS_DIM = 2207;
export const EXTRA_DIM = OBS_DIM - PATCH_DIM; // 29
/** Lighter nets have 8 actions (the default); Shade nets have 5 (stay, N, S, E, W). */
export const N_ACTIONS = 8;
export const N_SHADE_ACTIONS = 5;
export const ALLOWED_N_ACTIONS: readonly number[] = [N_ACTIONS, N_SHADE_ACTIONS];
const CONV1 = 16;
const CONV2 = 32;
const HIDDEN = 256;
const P2 = Math.floor((P + 2 * 1 - 3) / 2) + 1; // 6: conv2 output side
const FLAT_DIM = CONV2 * P2 * P2; // 1152
const FC_IN = FLAT_DIM + EXTRA_DIM; // 1181

/** Tensor names in export order, with the shape each must have, for a net with nActions actions. */
export function tensorShapes(nActions: number): Readonly<Record<TensorName, readonly number[]>> {
  return {
    "conv1.weight": [CONV1, N_CH, 3, 3],
    "conv1.bias": [CONV1],
    "conv2.weight": [CONV2, CONV1, 3, 3],
    "conv2.bias": [CONV2],
    "fc.weight": [HIDDEN, FC_IN],
    "fc.bias": [HIDDEN],
    "pi.weight": [nActions, HIDDEN],
    "pi.bias": [nActions],
    "v.weight": [1, HIDDEN],
    "v.bias": [1],
  };
}
/** Shapes for a lighter net (8 actions). */
export const TENSOR_SHAPES: Readonly<Record<TensorName, readonly number[]>> = tensorShapes(N_ACTIONS);
export type TensorName =
  | "conv1.weight"
  | "conv1.bias"
  | "conv2.weight"
  | "conv2.bias"
  | "fc.weight"
  | "fc.bias"
  | "pi.weight"
  | "pi.bias"
  | "v.weight"
  | "v.bias";
export const TENSORS = Object.keys(TENSOR_SHAPES) as TensorName[];

/** One tensor as written by export_weights. */
export interface TensorDoc {
  shape: number[];
  data: string; // base64 of little-endian float32
}

/** The weight file written by export_weights. */
export interface PolicyDoc {
  format: string;
  version: number;
  arch: string;
  obs_dim: number;
  n_actions: number;
  meta?: Record<string, unknown>;
  tensors: Record<string, TensorDoc>;
}

/** A loaded network: decoded weights plus preallocated activation buffers. */
export interface PolicyNet {
  readonly meta: Record<string, unknown>;
  readonly nActions: number;
  /** Decoded tensors in torch layout, as in the file. forward() reads the transposed copies below. */
  readonly w: Readonly<Record<TensorName, Float32Array>>;
  readonly conv1T: Float32Array; // conv1.weight as [in, kh, kw, out]
  readonly conv2T: Float32Array; // conv2.weight as [in, kh, kw, out]
  readonly fcT: Float32Array; // fc.weight as [in, out]
  /** Scratch buffers reused by every forward() call on this net (not re-entrant). */
  readonly acc1: Float64Array; // conv1 accumulators (11 * 11 * 16), pixel-major
  readonly a1: Float32Array; // conv1 output after ReLU, (16, 11, 11)
  readonly acc2: Float64Array; // conv2 accumulators (6 * 6 * 32), pixel-major
  readonly fcIn: Float32Array; // conv2 output flattened (1152) + extra obs (29)
  readonly accH: Float64Array; // fc accumulators (256)
  readonly h3: Float32Array; // fc output after ReLU (256)
}

export interface PolicyOutput {
  logits: Float32Array; // nActions
  value: number;
}

/** Decodes base64 to bytes in browsers (atob) and in Node (Buffer), without importing node modules. */
function base64ToBytes(b64: string): Uint8Array {
  if (typeof atob === "function") {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  const B = (globalThis as { Buffer?: { from(s: string, enc: string): Uint8Array } }).Buffer;
  if (!B) throw new Error("policy: no base64 decoder (need atob or Buffer)");
  return new Uint8Array(B.from(b64, "base64"));
}

/** Little-endian float32 decode, independent of host endianness and of byte alignment. */
function decodeF32(b64: string, expected: number, name: string): Float32Array {
  const bytes = base64ToBytes(b64);
  if (bytes.length !== expected * 4) throw new Error(`policy: tensor ${name} has ${bytes.length} bytes, expected ${expected * 4}`);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const out = new Float32Array(expected);
  for (let i = 0; i < expected; i++) out[i] = view.getFloat32(i * 4, true);
  return out;
}

function isRecord(x: unknown): x is Record<string, unknown> {
  return typeof x === "object" && x !== null && !Array.isArray(x);
}

/** Validates a weight document (parsed JSON) and builds a ready-to-run net. Throws on any mismatch. */
export function loadPolicy(doc: unknown): PolicyNet {
  if (!isRecord(doc)) throw new Error("policy: weight file is not an object");
  const check = (key: string, want: string | number) => {
    if (doc[key] !== want) throw new Error(`policy: ${key} is ${JSON.stringify(doc[key])}, expected ${JSON.stringify(want)}`);
  };
  check("format", POLICY_FORMAT);
  check("version", POLICY_VERSION);
  check("arch", ARCH);
  check("obs_dim", OBS_DIM);
  const nActions = doc.n_actions;
  if (typeof nActions !== "number" || !ALLOWED_N_ACTIONS.includes(nActions)) {
    throw new Error(`policy: n_actions is ${JSON.stringify(nActions)}, expected one of ${JSON.stringify(ALLOWED_N_ACTIONS)}`);
  }
  const shapes = tensorShapes(nActions);
  const tensors = doc.tensors;
  if (!isRecord(tensors)) throw new Error("policy: missing tensors");
  for (const name of Object.keys(tensors)) {
    // hasOwnProperty, not `in`: `in` would also accept inherited names such as "constructor".
    if (!Object.prototype.hasOwnProperty.call(shapes, name)) throw new Error(`policy: unexpected tensor ${name}`);
  }
  const w = {} as Record<TensorName, Float32Array>;
  for (const name of TENSORS) {
    const t = tensors[name];
    if (!isRecord(t) || !Array.isArray(t.shape) || typeof t.data !== "string") throw new Error(`policy: missing or malformed tensor ${name}`);
    const want = shapes[name];
    if (t.shape.length !== want.length || t.shape.some((d, i) => d !== want[i])) {
      throw new Error(`policy: tensor ${name} has shape [${t.shape.join(", ")}], expected [${want.join(", ")}]`);
    }
    w[name] = decodeF32(t.data, want.reduce((a, b) => a * b, 1), name);
  }
  return {
    meta: isRecord(doc.meta) ? doc.meta : {},
    nActions,
    w,
    conv1T: transposeConv(w["conv1.weight"], CONV1, N_CH),
    conv2T: transposeConv(w["conv2.weight"], CONV2, CONV1),
    fcT: transposeLinear(w["fc.weight"], HIDDEN, FC_IN),
    acc1: new Float64Array(P * P * CONV1),
    a1: new Float32Array(CONV1 * P * P),
    acc2: new Float64Array(P2 * P2 * CONV2),
    fcIn: new Float32Array(FC_IN),
    accH: new Float64Array(HIDDEN),
    h3: new Float32Array(HIDDEN),
  };
}

/** [out, in, 3, 3] -> [in, 3, 3, out]. */
function transposeConv(w: Float32Array, cout: number, cin: number): Float32Array {
  const t = new Float32Array(w.length);
  for (let o = 0; o < cout; o++) {
    for (let c = 0; c < cin; c++) {
      for (let k = 0; k < 9; k++) t[(c * 9 + k) * cout + o] = w[(o * cin + c) * 9 + k];
    }
  }
  return t;
}

/** [out, in] -> [in, out]. */
function transposeLinear(w: Float32Array, nOut: number, nIn: number): Float32Array {
  const t = new Float32Array(w.length);
  for (let o = 0; o < nOut; o++) {
    for (let i = 0; i < nIn; i++) t[i * nOut + o] = w[o * nIn + i];
  }
  return t;
}

/**
 * 3x3 convolution, padding 1, then ReLU, computed input-major (see header).
 * x is (cin, side, side); wT is [cin, 3, 3, cout]; acc is float64 scratch of
 * outSide * outSide * cout, pixel-major. Input pixel (iy, ix) sits at padded
 * row iy + 1, and output row oy reads padded rows stride*oy .. stride*oy + 2, so
 * tap kh contributes to oy = (iy + 1 - kh) / stride when that is a whole number
 * in range (likewise for columns). The result is written to out as
 * (cout, outSide, outSide), i.e. torch (C, H, W) flatten order.
 */
function conv3x3Relu(
  x: Float32Array,
  cin: number,
  side: number,
  wT: Float32Array,
  bias: Float32Array,
  cout: number,
  stride: number,
  acc: Float64Array,
  out: Float32Array,
): void {
  const outSide = Math.floor((side - 1) / stride) + 1;
  const nPix = outSide * outSide;
  for (let p = 0; p < nPix; p++) for (let o = 0; o < cout; o++) acc[p * cout + o] = bias[o];
  for (let c = 0; c < cin; c++) {
    for (let iy = 0; iy < side; iy++) {
      for (let ix = 0; ix < side; ix++) {
        const v = x[(c * side + iy) * side + ix];
        if (v === 0) continue;
        for (let kh = 0; kh < 3; kh++) {
          const ty = iy + 1 - kh;
          if (ty < 0 || ty % stride !== 0) continue;
          const oy = ty / stride;
          if (oy >= outSide) continue;
          for (let kw = 0; kw < 3; kw++) {
            const tx = ix + 1 - kw;
            if (tx < 0 || tx % stride !== 0) continue;
            const ox = tx / stride;
            if (ox >= outSide) continue;
            const wb = (c * 9 + kh * 3 + kw) * cout;
            const ab = (oy * outSide + ox) * cout;
            for (let o = 0; o < cout; o++) acc[ab + o] += wT[wb + o] * v;
          }
        }
      }
    }
  }
  for (let o = 0; o < cout; o++) {
    for (let p = 0; p < nPix; p++) {
      const a = acc[p * cout + o];
      out[o * nPix + p] = a > 0 ? a : 0;
    }
  }
}

/** acc = b + W x with W given transposed as [in, out]; skips zero inputs. ReLU into out (float32). */
function linearReluT(x: Float32Array, nIn: number, wT: Float32Array, bias: Float32Array, nOut: number, acc: Float64Array, out: Float32Array): void {
  for (let o = 0; o < nOut; o++) acc[o] = bias[o];
  for (let i = 0; i < nIn; i++) {
    const v = x[i];
    if (v === 0) continue;
    const base = i * nOut;
    for (let o = 0; o < nOut; o++) acc[o] += wT[base + o] * v;
  }
  for (let o = 0; o < nOut; o++) out[o] = acc[o] > 0 ? acc[o] : 0;
}

/** y[o] = b[o] + sum_i W[o, i] x[i] with W in [out, in] layout; optional ReLU. Writes into `out`. */
function linear(x: Float32Array, nIn: number, weight: Float32Array, bias: Float32Array, nOut: number, relu: boolean, out: Float32Array): void {
  for (let o = 0; o < nOut; o++) {
    const wo = o * nIn;
    let acc = bias[o]; // float64 accumulator
    for (let i = 0; i < nIn; i++) acc += weight[wo + i] * x[i];
    out[o] = relu && acc < 0 ? 0 : acc;
  }
}

/** One forward pass. `obs` must have OBS_DIM values. Allocates only the returned logits. */
export function forward(net: PolicyNet, obs: Float32Array): PolicyOutput {
  if (obs.length !== OBS_DIM) throw new Error(`policy: obs has ${obs.length} values, expected ${OBS_DIM}`);
  const { w, acc1, a1, acc2, fcIn, accH, h3 } = net;
  // The patch is the first PATCH_DIM obs values, already in (C, H, W) order: read it in place.
  conv3x3Relu(obs, N_CH, P, net.conv1T, w["conv1.bias"], CONV1, 1, acc1, a1);
  // conv2 writes straight into the head of the fc input, in flatten (C, H, W) order.
  conv3x3Relu(a1, CONV1, P, net.conv2T, w["conv2.bias"], CONV2, 2, acc2, fcIn);
  for (let i = 0; i < EXTRA_DIM; i++) fcIn[FLAT_DIM + i] = obs[PATCH_DIM + i];
  linearReluT(fcIn, FC_IN, net.fcT, w["fc.bias"], HIDDEN, accH, h3);
  const logits = new Float32Array(net.nActions);
  linear(h3, HIDDEN, w["pi.weight"], w["pi.bias"], net.nActions, false, logits);
  const vw = w["v.weight"];
  let v = w["v.bias"][0];
  for (let i = 0; i < HIDDEN; i++) v += vw[i] * h3[i];
  return { logits, value: v };
}

/** Argmax; ties go to the lowest index, like torch.argmax. */
export function greedyAction(logits: ArrayLike<number>): number {
  let best = 0;
  for (let i = 1; i < logits.length; i++) if (logits[i] > logits[best]) best = i;
  return best;
}

/**
 * Samples from softmax(logits) by inverse CDF with a uniform u in [0, 1).
 * Uses the max-shifted exponentials for stability; u at or past the total mass
 * (floating-point edge) returns the last action with nonzero probability.
 */
export function sampleAction(logits: ArrayLike<number>, u: number): number {
  const n = logits.length;
  let max = -Infinity;
  for (let i = 0; i < n; i++) if (logits[i] > max) max = logits[i];
  let total = 0;
  for (let i = 0; i < n; i++) total += Math.exp(logits[i] - max);
  let target = u * total;
  let last = 0;
  for (let i = 0; i < n; i++) {
    const p = Math.exp(logits[i] - max);
    if (p > 0) last = i;
    if (target < p) return i;
    target -= p;
  }
  return last;
}
