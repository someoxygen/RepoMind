import { spawnSync } from "node:child_process";

/**
 * pnpm test:e2e:screenshots <stage-1|stage-2|stage-3b|stage-4|all>[,...] [playwright args]
 *
 * The only way to rewrite the approved screenshots in docs/screenshots
 * (tests/e2e/screenshot-path.ts). Runs the E2E suite with
 * UPDATE_SCREENSHOTS set; a plain `pnpm test:e2e` writes to
 * test-results/screenshots instead. Run `pnpm build` first.
 */
const STAGES = ["stage-1", "stage-2", "stage-3b", "stage-4", "all"];
const [stages, ...rest] = process.argv.slice(2);
const list = (stages ?? "").split(",").filter(Boolean);
if (!list.length || list.some((s) => !STAGES.includes(s))) {
  console.error(`usage: pnpm test:e2e:screenshots <${STAGES.join("|")}>[,...] [playwright args]`);
  process.exit(2);
}
console.log(`rewriting approved screenshots for: ${list.join(", ")}`);
const r = spawnSync("pnpm", ["exec", "playwright", "test", ...rest], { stdio: "inherit", shell: process.platform === "win32", env: { ...process.env, UPDATE_SCREENSHOTS: list.join(",") } });
process.exit(r.status ?? 1);
