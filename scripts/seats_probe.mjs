// Phase 7.4 in real browser tabs over WebRTC: a guest leaves mid-night and a bot plays on; the
// guest comes back in a new tab and takes the Keeper back; a frozen tab is dropped and rejoins
// with "Take it back". Reads window.__lanternfall (?debug=1, read-only).
// Serve apps/web/out (e.g. python -m http.server 4173), start Chrome with --remote-debugging-port, then:
// Usage: node scripts/seats_probe.mjs <debugPort> <origin>
const [port, origin] = process.argv.slice(2);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log(`[${((Date.now() - T0) / 1000).toFixed(1)} s]`, ...a);
const T0 = Date.now();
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
  const L = (expr) => ev(`window.__lanternfall ? (${expr}) : null`);
  const close = () => fetch(`http://127.0.0.1:${port}/json/close/${t.id}`);
  return { name, send, ev, text, click, key, L, close, logs };
}
const waitFor = async (t, pred, ms, what) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { const s = await t.text(); if (pred(s)) return s; await sleep(300); }
  throw new Error(`${t.name}: timed out waiting for ${what}\n` + (await t.text()).slice(0, 800) + "\nLOGS " + t.logs.join("\n"));
};
const joinAs = async (t, code) => {
  await t.send("Page.navigate", { url: `${origin}/room/?code=${code}&debug=1` });
  await waitFor(t, (s) => s.includes("Join"), 20000, "join screen");
  for (let i = 0; i < 20 && !/Opening room|host starts|Waiting for the other|Until dawn/i.test(await t.text()); i++) { await sleep(700); await t.click("Join"); }
};
const state = async (t) => ({ tick: await t.L("__lanternfall.tick()"), seats: await t.L("__lanternfall.seats()"), stats: await t.L("__lanternfall.stats()") });
const result = {};

const A = await tab("A"), B = await tab("B");
await A.send("Page.navigate", { url: `${origin}/room/?debug=1` });
await waitFor(A, (s) => s.includes("Create a room"), 20000, "choose screen");
for (let i = 0; i < 20 && !/Opening room|Waiting for the other/.test(await A.text()); i++) { await sleep(700); await A.click("Create a room"); }
const code = (await waitFor(A, (s) => s.includes("Waiting for the other player"), 30000, "host lobby")).match(/room code\s*\n\s*([A-Z0-9]{5})/i)[1];
await joinAs(B, code);
await waitFor(A, (s) => s.includes("Both players are here"), 90000, "guest seated");
await waitFor(A, (s) => /If your friend leaves/.test(s), 30000, "brains loaded");
result.lobbyLine = (await A.text()).split("\n").find((l) => l.includes("If your friend leaves"));
await A.click("Start the night");
await waitFor(B, (s) => /until dawn/i.test(s), 20000, "guest night");
log("night started", code);
await sleep(4000);

// 1. B closes its tab.
const before = await state(A);
await B.close();
const tLeave = Date.now();
const toast = await waitFor(A, (s) => /The other player left|Nothing from the other player/.test(s), 30000, "leave toast");
result.leave = { toastAfterMs: Date.now() - tLeave, toast: toast.split("\n").find((l) => /other player/.test(l)), hostTickAtClose: before.tick };
await sleep(3000);
const afterLeave = await state(A);
result.leave.hostTickAfter3s = afterLeave.tick;
result.leave.bot = afterLeave.seats.bot;
log("leave", result.leave);

// 2. A new tab joins with the same code mid-night.
const C = await tab("C");
const tJoin = Date.now();
await joinAs(C, code);
await waitFor(C, (s) => /until dawn/i.test(s), 60000, "rejoined night");
const cJoined = await state(C);
const aNow = await state(A);
result.rejoin = { connectAndCatchUpMs: Date.now() - tJoin, joinerTick: cJoined.tick, hostTick: aNow.tick, joinAt: cJoined.seats.joinAt, joinerChecksOk: cJoined.stats.checksOk };
await waitFor(A, (s) => /The other player is back/.test(s), 20000, "back toast");
// Wait until C plays, then hold Right on C and watch lighter 1 move on A.
for (let i = 0; i < 60 && !(await C.L("__lanternfall.seats().playing")); i++) await sleep(250);
const p0 = await A.L("__lanternfall.lighter(1)");
await C.send("Page.bringToFront");
await C.key("ArrowRight", "keyDown"); await sleep(1500); await C.key("ArrowRight", "keyUp");
await C.key("ArrowDown", "keyDown"); await sleep(1500); await C.key("ArrowDown", "keyUp");
await sleep(1000);
const p1 = await A.L("__lanternfall.lighter(1)");
result.rejoin.lilacOnHostBefore = p0; result.rejoin.lilacOnHostAfter = p1;
result.rejoin.sameOnBoth = JSON.stringify(await C.L("__lanternfall.lighter(1)")) === JSON.stringify(await A.L("__lanternfall.lighter(1)"));
await sleep(6000);
result.rejoin.joinerChecksOkLater = (await state(C)).stats.checksOk;
log("rejoin", result.rejoin);

// 3. C's tab hangs for 8 s (its main thread is blocked, so it sends nothing): the host drops it
// after 5 s; when it recovers it sees that, and takes its Keeper back.
const frozenAt = Date.now();
C.send("Runtime.evaluate", { expression: `setTimeout(() => { const e = Date.now() + 8000; while (Date.now() < e) {} }, 0); 1` });
await waitFor(A, (s) => /Nothing from the other player/.test(s), 30000, "timeout toast");
result.timeout = { dropAfterMs: Date.now() - frozenAt };
await waitFor(C, (s) => /stopped reaching the host/.test(s), 30000, "dropped banner");
result.timeout.bannerAfterMs = Date.now() - frozenAt;
await C.click("Take it back");
await waitFor(A, (s) => /The other player is back/.test(s), 30000, "back toast after take back");
for (let i = 0; i < 60 && !(await C.L("__lanternfall.seats().playing")); i++) await sleep(250);
result.timeout.playingAgain = await C.L("__lanternfall.seats().playing");
result.timeout.takeBackMs = Date.now() - frozenAt;
log("timeout", result.timeout);

// To dawn: both must agree.
await waitFor(A, (s) => /\bDawn\b/.test(s), 240000, "host dawn");
await waitFor(C, (s) => /\bDawn\b/.test(s), 30000, "joiner dawn");
await sleep(1500);
const fa = await state(A), fc = await state(C);
result.dawn = {
  host: { tick: fa.tick, checksOk: fa.stats.checksOk, waits: fa.stats.stalls, rejected: fa.stats.rejected },
  joiner: { tick: fc.tick, checksOk: fc.stats.checksOk, lastCheck: fc.stats.lastCheck },
  desync: /fell out of step/.test((await A.text()) + (await C.text())),
};
console.log(JSON.stringify({ code, ...result }, null, 1));
console.error("LOGS", JSON.stringify(A.logs), JSON.stringify(B.logs), JSON.stringify(C.logs));
process.exit(0);
