// Frame-time and draw-call probe for /play (Phase 6.6), driven over the Chrome DevTools Protocol.
//
// 1. Start the dev server:   npm --prefix apps/web run dev
// 2. Start a Chrome you can drive, with a throwaway profile, e.g.
//      chrome --headless=new --remote-debugging-port=9333 --user-data-dir=<tmp> --window-size=1280,720
//    Add --force-device-scale-factor=2 --disable-gpu-vsync --disable-frame-rate-limit for the uncapped DPR-2 case.
// 3. node scripts/fps_probe.mjs <port> <high|low> <seconds> <label> [out.json]
//
// It plays seed 21 in Race mode, fast-forwards the night to tick 300 so lanterns are lit, then records
// requestAnimationFrame intervals plus WebGL draw calls and triangles per frame for <seconds>.
// With vsync on, frame time is capped at the display rate; run uncapped to see the headroom.
// Needs Node 22+ (built-in WebSocket).
import { readFileSync, writeFileSync, existsSync } from "node:fs";
const [port, quality, seconds, label, out] = [process.argv[2], process.argv[3], Number(process.argv[4] ?? 10), process.argv[5] ?? "run", process.argv[6]];
if (!port || !["high", "low"].includes(quality)) throw new Error("usage: fps_probe.mjs <port> <high|low> <seconds> <label> [out.json]");
const tabs = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
const page = tabs.find((t) => t.type === "page");
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((r) => ws.addEventListener("open", r, { once: true }));
let id = 0;
const pending = new Map();
ws.addEventListener("message", (e) => {
  const m = JSON.parse(e.data);
  if (m.id && pending.has(m.id)) {
    pending.get(m.id)(m);
    pending.delete(m.id);
  }
});
const send = (method, params = {}) =>
  new Promise((r) => {
    const i = ++id;
    pending.set(i, r);
    ws.send(JSON.stringify({ id: i, method, params }));
  });
const evaluate = async (expr) => {
  const r = await send("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true });
  if (r.result?.exceptionDetails) throw new Error(JSON.stringify(r.result.exceptionDetails));
  return r.result?.result?.value;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

await send("Page.enable");
await send("Runtime.enable");
// Count draw calls and triangles per frame, before any page script runs.
await send("Page.addScriptToEvaluateOnNewDocument", {
  source: `(() => {
    const st = { calls: 0, tris: 0, frames: [] };
    window.__probe = st;
    const wrap = (P) => {
      if (!P) return;
      const tri = (mode, count, inst) => (mode === 4 ? (count / 3) * (inst || 1) : 0);
      const de = P.drawElements, da = P.drawArrays, dei = P.drawElementsInstanced, dai = P.drawArraysInstanced;
      P.drawElements = function (m, c, t, o) { st.calls++; st.tris += tri(m, c); return de.call(this, m, c, t, o); };
      P.drawArrays = function (m, f, c) { st.calls++; st.tris += tri(m, c); return da.call(this, m, f, c); };
      if (dei) P.drawElementsInstanced = function (m, c, t, o, n) { st.calls++; st.tris += tri(m, c, n); return dei.call(this, m, c, t, o, n); };
      if (dai) P.drawArraysInstanced = function (m, f, c, n) { st.calls++; st.tris += tri(m, c, n); return dai.call(this, m, f, c, n); };
    };
    wrap(window.WebGL2RenderingContext && WebGL2RenderingContext.prototype);
    wrap(window.WebGLRenderingContext && WebGLRenderingContext.prototype);
  })();`,
});
await send("Page.navigate", { url: "http://localhost:3000/play?seed=21" });
await sleep(4000);
await evaluate(`localStorage.setItem("lanternfall.quality", ${JSON.stringify(quality)}); true`);
await send("Page.reload");
// Wait for the brains to load and the start button to enable.
for (let i = 0; i < 60; i++) {
  const ok = await evaluate(`(() => { const b = [...document.querySelectorAll("button")].find(b => b.textContent.includes("Light the first lantern")); return !!b && !b.disabled; })()`);
  if (ok) break;
  await sleep(500);
}
await evaluate(`[...document.querySelectorAll("button")].find(b => b.textContent.includes("Light the first lantern")).click(); true`);
await sleep(3000);
// Mid-night: fast-forward the sim so lanterns are lit and the scene is busy.
await evaluate(`(() => { const s = window.__lf; while (s.sim.tick < 300) s.update(250); return s.sim.tick; })()`);
await sleep(1500);
const res = await evaluate(`new Promise((resolve) => {
  const st = window.__probe;
  const times = [], calls = [], tris = [];
  let last = performance.now();
  const end = last + ${seconds * 1000};
  st.calls = 0; st.tris = 0;
  function f(now) {
    times.push(now - last); last = now;
    calls.push(st.calls); tris.push(st.tris); st.calls = 0; st.tris = 0;
    if (now < end) requestAnimationFrame(f); else resolve({ times, calls, tris });
  }
  requestAnimationFrame(f);
})`);
const gl = await evaluate(`(() => { const c = document.querySelector("canvas"); const g = c.getContext("webgl2") || c.getContext("webgl"); const x = g.getExtension("WEBGL_debug_renderer_info"); return { renderer: x ? g.getParameter(x.UNMASKED_RENDERER_WEBGL) : g.getParameter(g.RENDERER), w: c.width, h: c.height, dpr: devicePixelRatio, aa: g.getContextAttributes().antialias, tick: window.__lf.sim.tick }; })()`);
const q = (a, p) => [...a].sort((x, y) => x - y)[Math.floor(p * (a.length - 1))];
const t = res.times.slice(1);
const calls = res.calls.slice(1).filter((c) => c > 0);
const tris = res.tris.slice(1).filter((c) => c > 0);
const row = {
      label,
      quality,
      gl,
      frames: t.length,
      fps_p50: +(1000 / q(t, 0.5)).toFixed(1),
      frame_ms_p50: +q(t, 0.5).toFixed(2),
      frame_ms_p95: +q(t, 0.95).toFixed(2),
      draw_calls_p50: q(calls, 0.5),
      triangles_p50: Math.round(q(tris, 0.5)),
      seconds,
      seed: 21,
      from_tick: 300,
};
console.log(JSON.stringify(row, null, 2));
if (out) {
  const doc = existsSync(out) ? JSON.parse(readFileSync(out, "utf8")) : { script: "scripts/fps_probe.mjs", runs: [] };
  doc.runs = doc.runs.filter((r) => r.label !== label).concat(row);
  writeFileSync(out, JSON.stringify(doc, null, 2) + "\n");
}
ws.close();
