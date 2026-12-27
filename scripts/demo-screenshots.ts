import { mkdirSync } from "node:fs";
import { chromium } from "@playwright/test";

/**
 * Stage 4 step 19: screenshots of the real demo analyses (dev DB) for the
 * legibility review. Needs a running server (`pnpm build && pnpm start`).
 * Usage: pnpm screenshots:demo [baseUrl]   -> docs/screenshots/stage-4/demo
 */
const BASE = process.argv[2] ?? "http://localhost:3000";
const OUT = "docs/screenshots/stage-4/demo";
const SNAPSHOTS: Record<string, string> = {
  axios: "7519a2bd-49e5-46d6-9adb-e3395d6a0337",
  hono: "cb248ad0-b224-4055-9efb-d3de7b322854",
  scrapy: "d53375c5-92a7-46a8-9cbf-5ff8a0bba2f0",
};
const SELECTED: Record<string, string> = { axios: "lib-core", hono: "src-router", scrapy: "scrapy-core" };
const DEVICES = { desktop: { width: 1280, height: 900 }, mobile: { width: 390, height: 844 } } as const;

async function main() {
  mkdirSync(OUT, { recursive: true });
  const browser = await chromium.launch();
  try {
    for (const [repo, id] of Object.entries(SNAPSHOTS)) {
      for (const [device, viewport] of Object.entries(DEVICES)) {
        for (const locale of ["tr", "en"]) {
          for (const theme of ["light", "dark"]) {
            const page = await browser.newPage({ viewport, colorScheme: theme as "light" | "dark", isMobile: device === "mobile" });
            await page.addInitScript((t) => window.localStorage.setItem("repomind-theme", t), theme);
            const shots = device === "desktop" ? [["architecture", "tab=architecture"], ["architecture-selected", `tab=architecture&module=${SELECTED[repo]}`]] : [["architecture-list", `tab=architecture&module=${SELECTED[repo]}`]];
            if (repo === "axios") shots.push(["summary", "tab=summary"]);
            for (const [name, query] of shots) {
              await page.goto(`${BASE}/${locale}/snapshots/${id}?${query}`, { waitUntil: "networkidle" });
              await page.waitForTimeout(800);
              await page.screenshot({ path: `${OUT}/${repo}-${name}-${device}-${locale}-${theme}.png`, fullPage: name !== "architecture" && name !== "architecture-selected" });
            }
            await page.close();
          }
        }
      }
    }
  } finally {
    await browser.close();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
