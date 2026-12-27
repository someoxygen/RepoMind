import { eq, sql } from "drizzle-orm";
import { EMBEDDING_DIMENSIONS, indexJobs, snapshots } from "@/infrastructure/db";
import { FakeEmbeddingProvider } from "@/infrastructure/embeddings";
import { FakeRepositorySource } from "@/infrastructure/github";
import { silentLogger } from "@/infrastructure/logger";
import { claimJob, enqueueSnapshot, indexVersion, realStageRunners, runJob } from "@/modules/indexing";
import { FIXTURE_NAME, FIXTURE_OWNER, FIXTURE_SHA, fixtureEntries } from "../../scripts/lib/fixture-repo";
import { buildTarGz } from "../../scripts/lib/tar";
import { LOCALES, THEMES, expect, expectNoHorizontalOverflow, resetDb, setTheme, test } from "./fixtures";
import { screenshotPath } from "./screenshot-path";

/**
 * Stage 2 indexing screen with a real pipeline run (fixture repo, fake
 * embeddings): real counts, skip reasons with examples, translated errors and
 * the quota-deferred state. The fixture gets one extra doc whose line 4 is too
 * long to embed (CJK, weight > limit), so the skipped-chunks list is real too.
 * Screenshots: docs/screenshots/stage-2, written only by
 * `pnpm test:e2e:screenshots stage-2` (otherwise test-results/screenshots).
 */
let readyId = "";
let runningId = "";
let deferredId = "";
let failedId = "";

test.beforeAll(async ({ db }) => {
  await resetDb(db);
  const embeddings = new FakeEmbeddingProvider(EMBEDDING_DIMENSIONS);
  const version = indexVersion(embeddings);
  const source = new FakeRepositorySource();
  const zh = ["# 指南", "", "第一段说明。", "说明".repeat(2_250), "", ...Array.from({ length: 40 }, (_, i) => `第 ${i} 行。`)].join("\n") + "\n";
  const archive = await buildTarGz([...fixtureEntries(), { name: `${FIXTURE_OWNER}-${FIXTURE_NAME}-f1x7ure/docs/zh.md`, content: zh }]);
  source.add({ owner: FIXTURE_OWNER, name: FIXTURE_NAME, description: null, licenseSpdx: "MIT", defaultBranch: "main", commitSha: FIXTURE_SHA }, archive);
  const runners = realStageRunners({
    db: db.db, repositories: source, embeddings, log: silentLogger, indexVersion: version, embeddingBatchSize: 16, neuronsPerDay: null,
    limits: { maxArchiveBytes: 50 << 20, maxUnpackedBytes: 200 << 20, maxFiles: 1500, maxFileBytes: 300 << 10, maxStoredTextBytes: 40 << 20 },
  });
  const ready = await enqueueSnapshot(db.db, { owner: FIXTURE_OWNER, name: FIXTURE_NAME, commitSha: FIXTURE_SHA, indexVersion: version });
  expect(await runJob(db.db, (await claimJob(db.db, "e2e"))!, runners, silentLogger)).toBe("ready");
  readyId = ready.snapshotId;

  // Frozen states, built from the ready snapshot's stats so the numbers are real.
  const [base] = await db.db.select({ stats: snapshots.stats }).from(snapshots).where(eq(snapshots.id, readyId));
  const make = async (sha: string, snap: Partial<typeof snapshots.$inferInsert>, job: Partial<typeof indexJobs.$inferInsert>) => {
    const r = await enqueueSnapshot(db.db, { owner: FIXTURE_OWNER, name: FIXTURE_NAME, commitSha: sha, indexVersion: version });
    await db.db.update(snapshots).set({ stats: base!.stats, ...snap }).where(eq(snapshots.id, r.snapshotId));
    await db.db.update(indexJobs).set(job).where(eq(indexJobs.id, r.jobId));
    return r.snapshotId;
  };
  const far = new Date(Date.now() + 3_600_000);
  runningId = await make("running", { status: "embedding", lastCompletedStage: "parsing" }, { status: "running", stage: "embedding", progress: 42, progressDetail: { done: 120, total: 286, unit: "chunks" }, attempts: 1, heartbeatAt: far });
  deferredId = await make("deferred", { status: "embedding", lastCompletedStage: "parsing" }, { status: "queued", stage: "embedding", progress: 30, attempts: 0, errorCode: "EMBEDDING_QUOTA", runAfter: far });
  failedId = await make("failed", { status: "failed", errorCode: "TOO_MANY_FILES" }, { status: "failed", errorCode: "TOO_MANY_FILES", attempts: 1 });
  await db.db.execute(sql`SELECT 1`);
});

test("ready snapshot shows real counts and skip reasons with examples (EN and TR)", async ({ page }) => {
  await page.goto(`/en/snapshots/${readyId}?tab=status`);
  await expect(page.getByTestId("status-ready")).toBeVisible();
  const stats = page.getByTestId("snapshot-stats");
  await expect(stats).toContainText("Indexed files");
  await expect(stats).toContainText("Unresolved local imports");
  const skipped = page.getByTestId("skipped-files");
  await expect(skipped.locator('[data-reason="secret"]')).toContainText("Possible secret");
  await skipped.locator('[data-reason="dependency_dir"] summary').click();
  await expect(skipped.locator('[data-reason="dependency_dir"]')).toContainText("node_modules/zod/index.js");
  await expect(skipped.locator('[data-reason="symlink"]')).toContainText("not followed");

  await page.goto(`/tr/snapshots/${readyId}?tab=status`);
  await expect(page.getByTestId("skipped-files").locator('[data-reason="secret"]')).toContainText("Gizli bilgi olabilir");
  await expect(page.getByTestId("snapshot-stats")).toContainText("İndekslenen dosya");
});

test("skipped code pieces are counted and listed with path:line (EN and TR)", async ({ page }) => {
  await page.goto(`/en/snapshots/${readyId}?tab=status`);
  const pieces = page.getByTestId("skipped-chunks");
  await expect(pieces).toContainText("Skipped code pieces (1)");
  await pieces.locator('[data-reason="line_too_long"] summary').click();
  await expect(pieces.locator('[data-reason="line_too_long"]')).toContainText("docs/zh.md:4");
  await page.goto(`/tr/snapshots/${readyId}?tab=status`);
  await expect(page.getByTestId("skipped-chunks")).toContainText("Atlanan kod parçaları (1)");
  await expect(page.getByTestId("skipped-chunks").locator('[data-reason="line_too_long"]')).toContainText("Tek bir satır embedding sınırından uzun");
});

test("in-progress, deferred and failed states are explained in both languages", async ({ page }) => {
  await page.goto(`/en/snapshots/${runningId}`);
  await expect(page.getByTestId("progress-text")).toContainText("120 of 286 chunks");
  await page.goto(`/tr/snapshots/${runningId}`);
  await expect(page.getByTestId("progress-text")).toContainText("286 parçadan 120");

  await page.goto(`/en/snapshots/${deferredId}`);
  await expect(page.getByTestId("job-waiting")).toContainText("Daily embedding quota reached");
  await page.goto(`/tr/snapshots/${deferredId}`);
  await expect(page.getByTestId("job-waiting")).toContainText("Günlük embedding kotası doldu");

  await page.goto(`/en/snapshots/${failedId}`);
  await expect(page.getByRole("status")).toContainText("more indexable files than the limit");
  await page.goto(`/tr/snapshots/${failedId}`);
  await expect(page.getByRole("status")).toContainText("sınırdan fazla indekslenebilir dosya");
});

const SCREENS = [
  { name: "indexing-ready", id: () => readyId, ready: '[data-testid="status-ready"]' },
  { name: "indexing-in-progress", id: () => runningId, ready: '[data-state="current"]' },
  { name: "indexing-deferred", id: () => deferredId, ready: '[data-testid="job-waiting"]' },
  { name: "indexing-failed", id: () => failedId, ready: '[role="status"] .text-danger' },
] as const;

for (const screen of SCREENS) {
  for (const locale of LOCALES) {
    for (const theme of THEMES) {
      test(`screenshot ${screen.name} ${locale} ${theme}`, async ({ page }, info) => {
        await setTheme(page, theme);
        await page.goto(`/${locale}/snapshots/${screen.id()}${screen.name === "indexing-ready" ? "?tab=status" : ""}`);
        await page.locator(screen.ready).first().waitFor();
        for (const d of await page.locator("[data-testid=skipped-files] details, [data-testid=skipped-chunks] details").all()) await d.evaluate((el) => el.setAttribute("open", ""));
        await expectNoHorizontalOverflow(page);
        await page.screenshot({ path: screenshotPath("stage-2", `${info.project.name}/${screen.name}-${locale}-${theme}.png`), fullPage: true });
      });
    }
  }
}
