import { writeFileSync } from "node:fs";
import { chromium } from "@playwright/test";

/**
 * Page speed on a production build (Stage 5). Needs a running server:
 *   pnpm build && pnpm start   (or next start -p 3000)
 *   pnpm perf [baseUrl] <snapshotId> [--out file.json]
 * Each page is loaded 3 times in a fresh context with 4x CPU slowdown and a
 * slow-4G-like network (Lighthouse mobile defaults: 150 ms RTT, 1.6 Mbit/s
 * down); the median is reported. Metrics: TTFB, FCP, LCP, CLS, total
 * blocking time (long tasks over 50 ms), JS and total bytes transferred.
 */
const args = process.argv.slice(2).filter((a) => !a.startsWith("--"));
const outIdx = process.argv.indexOf("--out");
const out = outIdx > 0 ? process.argv[outIdx + 1] : null;
const base = (args.length > 1 ? args[0]! : "http://localhost:3000").replace(/\/$/, "");
const snapshotId = args.length > 1 ? args[1] : args[0];
if (!snapshotId) throw new Error("usage: pnpm perf [baseUrl] <snapshotId> [--out file.json]");

const PAGES = [
  { name: "home", path: "/en" },
  { name: "ask", path: `/en/snapshots/${snapshotId}` },
  { name: "summary", path: `/en/snapshots/${snapshotId}?tab=summary`, wait: "[data-testid=summary-purpose]" },
  { name: "architecture", path: `/en/snapshots/${snapshotId}?tab=architecture`, wait: "[data-testid=architecture]" },
];
const RUNS = 3;

interface Sample { ttfb: number; fcp: number; lcp: number; cls: number; tbt: number; jsKb: number; totalKb: number; ready: number }

async function measure(path: string, wait?: string): Promise<Sample> {
  const browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width: 412, height: 823 }, deviceScaleFactor: 2 });
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: 4 });
  await cdp.send("Network.emulateNetworkConditions", { offline: false, latency: 150, downloadThroughput: (1.6 * 1024 * 1024) / 8, uploadThroughput: (750 * 1024) / 8 });
  await page.addInitScript(() => {
    const w = window as unknown as { __perf: { lcp: number; cls: number; tbt: number } };
    w.__perf = { lcp: 0, cls: 0, tbt: 0 };
    new PerformanceObserver((l) => l.getEntries().forEach((e) => (w.__perf.lcp = e.startTime))).observe({ type: "largest-contentful-paint", buffered: true });
    new PerformanceObserver((l) => l.getEntries().forEach((e) => (w.__perf.cls += (e as unknown as { hadRecentInput: boolean; value: number }).hadRecentInput ? 0 : (e as unknown as { value: number }).value))).observe({ type: "layout-shift", buffered: true });
    new PerformanceObserver((l) => l.getEntries().forEach((e) => (w.__perf.tbt += Math.max(0, e.duration - 50)))).observe({ type: "longtask", buffered: true });
  });
  const t0 = Date.now();
  await page.goto(`${base}${path}`, { waitUntil: "load" });
  if (wait) await page.waitForSelector(wait, { timeout: 60_000 });
  const ready = Date.now() - t0;
  await page.waitForTimeout(1500);
  const m = await page.evaluate(() => {
    const nav = performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming;
    const fcp = performance.getEntriesByName("first-contentful-paint")[0]?.startTime ?? 0;
    const res = performance.getEntriesByType("resource") as PerformanceResourceTiming[];
    const js = res.filter((r) => r.name.endsWith(".js") || r.initiatorType === "script").reduce((n, r) => n + r.transferSize, 0);
    const total = res.reduce((n, r) => n + r.transferSize, 0) + nav.transferSize;
    const p = (window as unknown as { __perf: { lcp: number; cls: number; tbt: number } }).__perf;
    return { ttfb: nav.responseStart, fcp, lcp: p.lcp, cls: p.cls, tbt: p.tbt, jsKb: js / 1024, totalKb: total / 1024 };
  });
  await browser.close();
  return { ...m, ready };
}

const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]!;

async function main() {
  const results: Record<string, Sample> = {};
  for (const p of PAGES) {
    await measure(p.path, p.wait); // warm the server (first render compiles nothing in prod, but fills caches)
    const samples: Sample[] = [];
    for (let i = 0; i < RUNS; i++) samples.push(await measure(p.path, p.wait));
    const keys = Object.keys(samples[0]!) as (keyof Sample)[];
    results[p.name] = Object.fromEntries(keys.map((k) => [k, Math.round(median(samples.map((s) => s[k])) * (k === "cls" ? 1000 : 1)) / (k === "cls" ? 1000 : 1)])) as unknown as Sample;
  }
  console.log("| Page | TTFB ms | FCP ms | LCP ms | CLS | TBT ms | Ready ms | JS KB | Total KB |\n|---|---|---|---|---|---|---|---|---|");
  for (const [name, r] of Object.entries(results)) console.log(`| ${name} | ${Math.round(r.ttfb)} | ${Math.round(r.fcp)} | ${Math.round(r.lcp)} | ${r.cls} | ${Math.round(r.tbt)} | ${r.ready} | ${Math.round(r.jsKb)} | ${Math.round(r.totalKb)} |`);
  if (out) writeFileSync(out, `${JSON.stringify({ base, at: new Date().toISOString(), throttling: "4x CPU, 150 ms RTT, 1.6 Mbit/s", runs: RUNS, results }, null, 2)}\n`);
}

void main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exitCode = 1;
});
