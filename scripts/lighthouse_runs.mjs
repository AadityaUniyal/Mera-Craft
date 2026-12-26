// Lighthouse scores for the built site (Phase 6.7), as the median of several runs.
//
// 1. Build and serve the static export:
//      npm --prefix apps/web run build
//      python -m http.server 4173 --bind 127.0.0.1 --directory apps/web/out
// 2. node scripts/lighthouse_runs.mjs <url> <mobile|desktop> <runs> <label> <out.json>
//    e.g. node scripts/lighthouse_runs.mjs http://127.0.0.1:4173/ mobile 3 home_mobile eval/lighthouse.json
//
// It runs `npx lighthouse@13.9.1` (CHROME_PATH picks the browser) with default settings: simulated
// throttling, and for "mobile" an emulated mid-range phone with a 4x slower CPU. Every run starts
// with a fresh Chrome profile, so caches (including compiled shaders) are cold. Raw reports go to a
// temporary folder; only the scores and the main metrics are kept, per run and as the median.
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const [url, formFactor, runsArg, label, out] = process.argv.slice(2);
const runs = Number(runsArg);
if (!url || !["mobile", "desktop"].includes(formFactor) || !(runs >= 1) || !label || !out) {
  throw new Error("usage: lighthouse_runs.mjs <url> <mobile|desktop> <runs> <label> <out.json>");
}
const VERSION = "13.9.1";
const dir = mkdtempSync(join(tmpdir(), "lh-"));
const metric = (a, id) => Math.round(a[id].numericValue);
const rows = [];
for (let i = 0; i < runs; i++) {
  const path = join(dir, `${label}-${i}.json`);
  const args = [
    "--yes",
    `lighthouse@${VERSION}`,
    url,
    "--only-categories=performance,accessibility,best-practices,seo",
    "--output=json",
    `--output-path=${path}`,
    "--chrome-flags=--headless=new",
    "--quiet",
  ];
  if (formFactor === "desktop") args.push("--preset=desktop");
  execFileSync("npx", args, { stdio: "inherit", shell: process.platform === "win32" });
  const r = JSON.parse(readFileSync(path, "utf8"));
  const a = r.audits;
  rows.push({
    performance: Math.round(r.categories.performance.score * 100),
    accessibility: Math.round(r.categories.accessibility.score * 100),
    best_practices: Math.round(r.categories["best-practices"].score * 100),
    seo: Math.round(r.categories.seo.score * 100),
    fcp_ms: metric(a, "first-contentful-paint"),
    lcp_ms: metric(a, "largest-contentful-paint"),
    tbt_ms: metric(a, "total-blocking-time"),
    cls: +a["cumulative-layout-shift"].numericValue.toFixed(3),
    speed_index_ms: metric(a, "speed-index"),
    failed_accessibility: r.categories.accessibility.auditRefs
      .filter((x) => a[x.id].score !== null && a[x.id].score < 1)
      .map((x) => x.id),
  });
  console.log(label, i + 1, "/", runs, JSON.stringify(rows[rows.length - 1]));
}
const median = (k) => {
  const v = rows.map((r) => r[k]).sort((x, y) => x - y);
  return v[Math.floor((v.length - 1) / 2)];
};
const keys = ["performance", "accessibility", "best_practices", "seo", "fcp_ms", "lcp_ms", "tbt_ms", "cls", "speed_index_ms"];
const entry = {
  label,
  url,
  form_factor: formFactor,
  lighthouse: VERSION,
  runs: rows,
  median: Object.fromEntries(keys.map((k) => [k, median(k)])),
};
const doc = existsSync(out) ? JSON.parse(readFileSync(out, "utf8")) : { script: "scripts/lighthouse_runs.mjs", results: [] };
doc.results = doc.results.filter((r) => r.label !== label).concat(entry);
writeFileSync(out, JSON.stringify(doc, null, 2) + "\n");
console.log(label, "median", JSON.stringify(entry.median));
