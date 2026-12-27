import { eq } from "drizzle-orm";
import { indexJobs, snapshots } from "@/infrastructure/db";
import { silentLogger } from "@/infrastructure/logger";
import { claimJob, enqueueSnapshot, runJob, type StageRunners } from "@/modules/indexing";
import { LOCALES, THEMES, expect, expectNoHorizontalOverflow, resetDb, setTheme, test } from "./fixtures";

/**
 * Saves every Stage 1 screen in TR/EN x light/dark at desktop and mobile size
 * (docs/screenshots/stage-1). These are review artifacts, not pixel baselines:
 * baselines are only compared inside the Playwright Docker image (plan R7).
 */
const instant: StageRunners["downloading"] = async (ctx) => ctx.progress(100);

let readyId = "";
let runningId = "";

test.beforeAll(async ({ db }) => {
  await resetDb(db);
  const stamp = Date.now().toString(16);
  const ready = await enqueueSnapshot(db.db, {
    owner: "repomind-fixture", name: "fake-job", commitSha: `shot-ready-${stamp}`, indexVersion: "v1|fake|1024|chunker-v1", stats: { fake: true },
  });
  const lease = await claimJob(db.db, "screenshot");
  await runJob(db.db, lease!, { downloading: instant, parsing: instant, embedding: instant, analyzing: instant }, silentLogger);
  readyId = ready.snapshotId;

  // A job frozen mid-way (embedding, 50%) to capture the in-progress screen.
  const running = await enqueueSnapshot(db.db, {
    owner: "repomind-fixture", name: "fake-job-in-progress", commitSha: `shot-running-${stamp}`, indexVersion: "v1|fake|1024|chunker-v1", stats: { fake: true },
  });
  await db.db.update(snapshots).set({ status: "embedding", lastCompletedStage: "parsing" }).where(eq(snapshots.id, running.snapshotId));
  await db.db
    .update(indexJobs)
    .set({ status: "running", stage: "embedding", progress: 50, attempts: 1, heartbeatAt: new Date(Date.now() + 3_600_000) })
    .where(eq(indexJobs.id, running.jobId));
  runningId = running.snapshotId;
});

const SCREENS = [
  { name: "home", path: () => "", ready: "h1" },
  { name: "indexing-in-progress", path: () => `/snapshots/${runningId}`, ready: '[data-state="current"]' },
  { name: "indexing-ready", path: () => `/snapshots/${readyId}`, ready: '[data-testid="status-ready"]' },
  { name: "not-found", path: () => "/does-not-exist", ready: "h1" },
] as const;

for (const screen of SCREENS) {
  for (const locale of LOCALES) {
    for (const theme of THEMES) {
      test(`${screen.name} ${locale} ${theme}`, async ({ page, consoleErrors }, info) => {
        await setTheme(page, theme);
        const response = await page.goto(`/${locale}${screen.path()}`);
        expect(response?.status()).toBe(screen.name === "not-found" ? 404 : 200);
        await page.locator(screen.ready).first().waitFor();
        await expect(page.locator("html")).toHaveAttribute("lang", locale);
        if (theme === "dark") await expect(page.locator("html")).toHaveClass(/dark/);
        else await expect(page.locator("html")).not.toHaveClass(/dark/);
        await expectNoHorizontalOverflow(page);
        await page.screenshot({
          // The approved Stage 1 record is only rewritten on request (UPDATE_STAGE1_SCREENSHOTS=1).
          path: `${process.env.UPDATE_STAGE1_SCREENSHOTS ? "docs/screenshots/stage-1" : "test-results/screenshots/stage-1"}/${info.project.name}/${screen.name}-${locale}-${theme}.png`,
          fullPage: true,
          animations: "disabled",
        });
        // 404 responses log a console error for the document itself; ignore only that.
        expect(consoleErrors.filter((e) => !(screen.name === "not-found" && /404/.test(e)))).toEqual([]);
      });
    }
  }
}

for (const locale of LOCALES) {
  for (const theme of THEMES) {
    test(`mobile menu open ${locale} ${theme}`, async ({ page, consoleErrors }, info) => {
      test.skip(info.project.name !== "mobile", "the menu exists only on mobile");
      await setTheme(page, theme);
      await page.goto(`/${locale}`);
      await page.getByTestId("mobile-menu-button").click();
      await expect(page.getByTestId("header-settings-mobile")).toBeVisible();
      await expectNoHorizontalOverflow(page);
      await page.screenshot({ path: `${process.env.UPDATE_STAGE1_SCREENSHOTS ? "docs/screenshots/stage-1" : "test-results/screenshots/stage-1"}/mobile/menu-open-${locale}-${theme}.png`, animations: "disabled" });
      expect(consoleErrors).toEqual([]);
    });
  }
}
