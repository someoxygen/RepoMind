import AxeBuilder from "@axe-core/playwright";
import { sql } from "drizzle-orm";
import { enqueueSnapshot } from "@/modules/indexing";
import type { DbHandle } from "@/infrastructure/db";
import { LOCALES, THEMES, expect, expectNoHorizontalOverflow, resetDb, setTheme, test } from "./fixtures";

/** Home page: a demo card is a link only when its repository has a ready snapshot, and its status is true. */
const TEXT = {
  tr: { ready: "Hazır", indexing: "İndeksleniyor", failed: "İndeksleme başarısız oldu", missing: "Henüz indekslenmedi" },
  en: { ready: "Ready", indexing: "Indexing", failed: "Indexing failed", missing: "Not indexed yet" },
} as const;

async function add(db: DbHandle, owner: string, name: string, n: number, status: string) {
  const { snapshotId } = await enqueueSnapshot(db.db, { owner, name, isDemo: true, commitSha: `e2e0${String(n).padStart(36, "0")}`, indexVersion: "v1|fake|1024|e2e-home" });
  await db.db.execute(sql`UPDATE snapshots SET status = ${status}::snapshot_status, ready_at = CASE WHEN ${status} = 'ready' THEN now() END WHERE id = ${snapshotId}`);
  return snapshotId;
}

test.beforeEach(({ db }) => resetDb(db));
test.afterAll(({ db }) => resetDb(db));
test.afterEach(({ consoleErrors }) => {
  expect(consoleErrors).toEqual([]);
});

for (const locale of LOCALES) {
  const text = TEXT[locale];

  test(`${locale}: each card shows its real state and only the ready one is a link`, async ({ page, db }) => {
    await page.goto(`/${locale}`);
    const card = (repo: string) => page.getByTestId("demo-card").filter({ hasText: repo });
    for (const repo of ["honojs/hono", "scrapy/scrapy", "axios/axios"]) await expect(card(repo)).toContainText(text.missing);
    await expect(page.getByTestId("demo-card").getByRole("link")).toHaveCount(0);

    const ready = await add(db, "honojs", "hono", 1, "ready");
    await add(db, "honojs", "hono", 2, "queued");
    await add(db, "scrapy", "scrapy", 3, "embedding");
    await add(db, "axios", "axios", 4, "failed");
    await page.reload();
    await expect(card("honojs/hono")).toContainText(text.ready);
    await expect(card("scrapy/scrapy")).toContainText(text.indexing);
    await expect(card("axios/axios")).toContainText(text.failed);
    await expect(page.getByTestId("demo-card").filter({ hasText: text.missing })).toHaveCount(0);
    await expect(page.getByTestId("demo-card").getByRole("link")).toHaveCount(1);
    const link = card("honojs/hono").getByRole("link");
    // The accessible name is the visible text of the card.
    await expect(link).toHaveAccessibleName(`honojs/hono TypeScript ${text.ready}`);
    await expect(link).toHaveAttribute("href", `/${locale}/snapshots/${ready}`);
  });

  test(`${locale}: a ready card opens with the keyboard and shows focus`, async ({ page, db }) => {
    const ready = await add(db, "scrapy", "scrapy", 5, "ready");
    await page.goto(`/${locale}`);
    const link = page.getByTestId("demo-card").getByRole("link");
    await expect(link).toBeVisible();
    for (let i = 0; i < 20 && !(await link.evaluate((el) => el === document.activeElement)); i++) await page.keyboard.press("Tab");
    await expect(link).toBeFocused();
    expect(await link.evaluate((el) => parseFloat(getComputedStyle(el).outlineWidth))).toBeGreaterThan(0);
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(new RegExp(`/${locale}/snapshots/${ready}$`));
  });

  for (const theme of THEMES) {
    test(`${locale} ${theme}: cards in every state pass axe and fit 320 px`, async ({ page, db }) => {
      await add(db, "honojs", "hono", 6, "ready");
      await add(db, "scrapy", "scrapy", 7, "failed");
      await setTheme(page, theme);
      await page.emulateMedia({ colorScheme: theme });
      await page.goto(`/${locale}`);
      await expect(page.getByTestId("demo-card").getByRole("link")).toBeVisible();
      const result = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
      expect(result.violations.map((v) => `${v.id}: ${v.nodes[0]?.target.join(" ")}`)).toEqual([]);
      await page.setViewportSize({ width: 320, height: 640 });
      await expectNoHorizontalOverflow(page);
    });
  }
}
