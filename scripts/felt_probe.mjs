// Felt latency in two real browser tabs over WebRTC: key press to the first animation frame where
// this tab draws its own Keeper 0.05 cells away. Reads window.__lanternfall (?debug=1, read-only).
// Serve apps/web/out (e.g. python -m http.server 4173), start Chrome with --remote-debugging-port, then:
// Usage: node scripts/felt_probe.mjs <debugPort> <origin> <predict 1|0> <trials>
const [port, origin, predictArg, trialsArg] = process.argv.slice(2);
const predict = predictArg !== "0";
const TRIALS = Number(trialsArg ?? 20);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function tab(name) {
  const t = await (await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: "PUT" })).json();
  const ws = new WebSocket(t.webSocketDebuggerUrl);
  await new Promise((r) => ws.addEventListener("open", r, { once: true }));
  let id = 0; const pending = new Map(); const logs = [];
  ws.addEventListener("message", (e) => {
    const m = JSON.parse(e.data);
    if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
    if (m.method === "Runtime.exceptionThrown") logs.push("EXC " + (m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text));
  });
  const send = (method, params = {}) => new Promise((r) => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
  const ev = async (expr) => (await send("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true })).result?.result?.value;
  await send("Page.enable"); await send("Runtime.enable"); await send("Network.enable");
  await send("Network.setCacheDisabled", { cacheDisabled: true });
  await send("Emulation.setDeviceMetricsOverride", { width: 1100, height: 760, deviceScaleFactor: 1, mobile: false });
  await send("Emulation.setFocusEmulationEnabled", { enabled: true });
  const text = () => ev(`document.body.innerText`);
  const click = (label) => ev(`(() => { const b = [...document.querySelectorAll("button")].find(b => b.textContent.trim().startsWith(${JSON.stringify(label)}) && !b.disabled); if (b) { b.click(); return true } return false })()`);
  const VK = { ArrowUp: 38, ArrowDown: 40, ArrowLeft: 37, ArrowRight: 39 };
  const key = (code, type) => send("Input.dispatchKeyEvent", { type, code, key: code, windowsVirtualKeyCode: VK[code] });
  return { name, send, ev, text, click, key, logs };
}
const waitFor = async (t, pred, ms, what) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { const s = await t.text(); if (pred(s)) return s; await sleep(400); }
  throw new Error(`${t.name}: timed out waiting for ${what}\n` + (await t.text()).slice(0, 600) + "\nLOGS " + t.logs.join("\n"));
};
const q = predict ? "debug=1" : "debug=1&predict=0";
const A = await tab("A"), B = await tab("B");
await A.send("Page.navigate", { url: `${origin}/room/?${q}` });
await waitFor(A, (s) => s.includes("Create a room"), 20000, "choose screen");
for (let i = 0; i < 20 && !/Opening room|Waiting for the other/.test(await A.text()); i++) { await sleep(700); await A.click("Create a room"); }
const lobbyA = await waitFor(A, (s) => s.includes("Waiting for the other player"), 30000, "host lobby");
const code = lobbyA.match(/room code\s*\n\s*([A-Z0-9]{5})/i)[1];
await B.send("Page.navigate", { url: `${origin}/room/?code=${code}&${q}` });
await waitFor(B, (s) => s.includes("Join"), 20000, "join screen");
for (let i = 0; i < 20 && !/Opening room|host starts|Waiting for the other/.test(await B.text()); i++) { await sleep(700); await B.click("Join"); }
await waitFor(A, (s) => s.includes("Both players are here"), 90000, "guest seated");
await waitFor(A, (s) => !s.includes("Loading the Shades"), 30000, "shades loaded");
await A.click("Start the night");
await waitFor(A, (s) => /until dawn/i.test(s), 20000, "host night");
await waitFor(B, (s) => /until dawn/i.test(s), 20000, "guest night");
await sleep(1500);

// In-page timer: armed before a press, it stamps the keydown and watches every animation frame.
const ARM = `(() => {
  const L = window.__lanternfall; if (!L) return "no hook";
  const P = (window.__probe = { dt: null, stunned: false });
  const from = L.drawn();
  addEventListener("keydown", function once() {
    removeEventListener("keydown", once, true);
    const t0 = performance.now();
    const loop = () => {
      if (L.stunned()) P.stunned = true;
      const p = L.drawn();
      if (Math.hypot(p.x - from.x, p.y - from.y) >= 0.05) { P.dt = performance.now() - t0; return; }
      if (performance.now() - t0 > 1500) { P.dt = -1; return; }
      requestAnimationFrame(loop);
    };
    requestAnimationFrame(loop);
  }, true);
  return "armed";
})()`;
const DIRS = ["ArrowRight", "ArrowDown", "ArrowLeft", "ArrowUp"];
const results = {};
for (const t of [A, B]) {
  await t.send("Page.bringToFront");
  const felt = []; let blocked = 0, stunned = 0, d = 0;
  for (let i = 0; felt.length < TRIALS && i < TRIALS * 3; i++) {
    if (/dawn broke|the night is over|desync/i.test(await t.text())) break;
    await sleep(900 + Math.random() * 400); // stand still, press at a random point of a tick
    const armed = await t.ev(ARM);
    if (armed !== "armed") throw new Error(armed);
    const code = DIRS[d % 4];
    await t.key(code, "keyDown");
    let r;
    for (let k = 0; k < 40; k++) { await sleep(50); r = await t.ev(`window.__probe`); if (r.dt !== null) break; }
    await t.key(code, "keyUp");
    if (r.stunned) stunned++;
    else if (r.dt < 0) { blocked++; d++; } // a wall that way: turn
    else felt.push(r.dt);
  }
  felt.sort((a, b) => a - b);
  const qq = (p) => Math.round(felt[Math.min(felt.length - 1, Math.floor(p * (felt.length - 1) + 0.5))] * 10) / 10;
  const pred = await t.ev(`window.__lanternfall.prediction()`);
  const stats = await t.ev(`window.__lanternfall.stats()`);
  results[t === A ? "host" : "guest"] = { trials: felt.length, blocked, stunned, feltMs: { min: qq(0), median: qq(0.5), p90: qq(0.9), max: qq(1) }, prediction: pred, hashChecksOk: stats.checksOk, waits: stats.stalls };
}
console.log(JSON.stringify({ predict, code, results }));
console.error("LOGS", JSON.stringify(A.logs), JSON.stringify(B.logs));
process.exit(0);
