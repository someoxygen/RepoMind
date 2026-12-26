import { setTimeout as sleep } from "node:timers/promises";
import { silentLogger } from "@/infrastructure/logger";
import { claimJob, enqueueSnapshot, runJob, type StageRunners } from "@/modules/indexing";
import { expect, resetDb, test } from "./fixtures";

test("the indexing page shows real stage progress of a fake job until ready", async ({ page, db }, info) => {
  test.skip(info.project.name !== "desktop", "one run is enough; screenshots cover mobile");
  await resetDb(db);
  const { snapshotId } = await enqueueSnapshot(db.db, {
    owner: "repomind-fixture", name: "fake-job", commitSha: `e2e-${Date.now()}`, indexVersion: "v1|fake|1024|chunker-v1", stats: { fake: true },
  });
  await page.goto(`/en/snapshots/${snapshotId}`);
  await expect(page.getByTestId("fake-badge")).toHaveText("Fake job");
  await expect(page.locator('[data-stage="downloading"]')).toHaveAttribute("data-state", "pending");

  // Slow enough that the 2 s poll observes intermediate states.
  const slow = async (ctx: Parameters<StageRunners["downloading"]>[0]) => {
    for (const p of [25, 50, 75, 100]) {
      await sleep(400);
      await ctx.progress(p);
    }
  };
  const lease = await claimJob(db.db, "e2e-worker");
  const run = runJob(db.db, lease!, { downloading: slow, parsing: slow, embedding: slow, analyzing: slow }, silentLogger);

  await expect(page.locator('[data-state="current"]')).toHaveCount(1, { timeout: 10_000 });
  await expect(page.getByRole("progressbar")).toBeVisible();
  expect(await run).toBe("ready");
  await expect(page.getByTestId("status-ready")).toBeVisible({ timeout: 10_000 });
  await expect(page.locator('[data-state="done"]')).toHaveCount(4);
});

test("unknown snapshot ids show a not-found state", async ({ page }) => {
  await page.goto("/en/snapshots/00000000-0000-4000-8000-000000000000");
  await expect(page.getByRole("heading", { name: "Snapshot not found" })).toBeVisible();
});
