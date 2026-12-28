import { mkdirSync, writeFileSync } from "node:fs";
import { chromium } from "@playwright/test";
import { smallestDiagramText } from "./lib/diagram-text";

/**
 * Stage 5: the real demo diagrams (dev DB) at 1280 and 1440 px, plus full
 * screen. Measures the smallest rendered diagram text (must be >= 11 px) and
 * horizontal overflow, and writes screenshots.
 * Usage: pnpm screenshots:diagram [baseUrl]  -> docs/screenshots/stage-5
 */
const BASE = process.argv[2] ?? "http://localhost:3000";
const OUT = "docs/screenshots/stage-5";
const SNAPSHOTS: Record<string, string> = {
  hono: "cb248ad0-b224-4055-9efb-d3de7b322854",
  axios: "7519a2bd-49e5-46d6-9adb-e3395d6a0337",
  scrapy: "d53375c5-92a7-46a8-9cbf-5ff8a0bba2f0",
};

async function main() {
  mkdirSync(OUT, { recursive: true });
  const browser = await chromium.launch();
  const rows: string[] = ["| Repo | Width | Mode | Diagram box | Smallest text | Texts measured | Horizontal scroll |", "|---|---|---|---|---|---|---|"];
  const results: unknown[] = [];
  let failed = false;
  try {
    for (const [repo, id] of Object.entries(SNAPSHOTS)) {
      for (const width of [1280, 1440]) {
        for (const mode of ["page", "fullscreen"] as const) {
          if (mode === "fullscreen" && repo !== "hono") continue;
          const page = await browser.newPage({ viewport: { width, height: 900 }, colorScheme: "light" });
          await page.addInitScript(() => window.localStorage.setItem("repomind-theme", "light"));
          await page.goto(`${BASE}/tr/snapshots/${id}?tab=architecture`, { waitUntil: "networkidle" });
          await page.getByTestId("graph-node").first().waitFor();
          if (mode === "fullscreen") await page.getByTestId("graph-fullscreen").click();
          await page.waitForTimeout(800);
          const box = (await page.getByTestId("architecture-graph").boundingBox())!;
          const text = await smallestDiagramText(page);
          const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
          const ok = text.px >= 11 && overflow <= 0;
          failed ||= !ok;
          rows.push(`| ${repo} | ${width} | ${mode} | ${Math.round(box.width)}×${Math.round(box.height)} | ${text.px} px (${text.sample}) | ${text.count} | ${overflow > 0 ? `${overflow} px` : "no"} |`);
          results.push({ repo, width, mode, box: { w: Math.round(box.width), h: Math.round(box.height) }, smallestPx: text.px, sample: text.sample, measured: text.count, overflow });
          await page.screenshot({ path: `${OUT}/${repo}-architecture-${width}${mode === "fullscreen" ? "-fullscreen" : ""}-tr-light.png`, fullPage: mode === "page" });
          await page.close();
        }
      }
    }
  } finally {
    await browser.close();
  }
  console.log(rows.join("\n"));
  writeFileSync(`${OUT}/diagram-check.json`, `${JSON.stringify({ base: BASE, at: new Date().toISOString(), results }, null, 2)}\n`);
  if (failed) process.exitCode = 1;
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
