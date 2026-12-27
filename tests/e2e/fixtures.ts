import { type Page, test as base, expect } from "@playwright/test";
import { sql } from "drizzle-orm";
import { createDb, type DbHandle } from "@/infrastructure/db";
import { TEST_DATABASE_URL } from "../integration/test-db";

export const LOCALES = ["tr", "en"] as const;
export const THEMES = ["light", "dark"] as const;
export type Theme = (typeof THEMES)[number];

/** Fails the test on any console error or React hydration warning. */
export const test = base.extend<{ consoleErrors: string[] }, { db: DbHandle }>({
  consoleErrors: [
    async ({ page }, use) => {
      const errors: string[] = [];
      page.on("console", (msg) => {
        if (msg.type() === "error" || /hydrat/i.test(msg.text())) errors.push(msg.text());
      });
      page.on("pageerror", (err) => errors.push(err.message));
      await use(errors);
    },
    { auto: true },
  ],
  // Worker-scoped so it can be used in beforeAll.
  db: [
    async ({}, use) => {
      const handle = createDb(TEST_DATABASE_URL, { max: 2 });
      await use(handle);
      await handle.close();
    },
    { scope: "worker" },
  ],
});

export { expect };

export async function setTheme(page: Page, theme: Theme | "system"): Promise<void> {
  await page.addInitScript((t) => window.localStorage.setItem("repomind-theme", t), theme);
}

/** Desktop shows the selectors inline; mobile hides them behind the menu button. */
export async function settings(page: Page) {
  const menu = page.getByTestId("mobile-menu-button");
  if (await menu.isVisible()) {
    if ((await menu.getAttribute("aria-expanded")) !== "true") await menu.click();
    return page.getByTestId("header-settings-mobile");
  }
  return page.getByTestId("header-settings-desktop");
}

export async function expectNoHorizontalOverflow(page: Page): Promise<void> {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow, "page must not scroll horizontally").toBeLessThanOrEqual(0);
}

/** E2E specs share the test database; each DB-using spec starts from empty tables. */
export async function resetDb(handle: DbHandle): Promise<void> {
  await handle.db.execute(sql`TRUNCATE repositories, snapshots, index_jobs, rate_limits RESTART IDENTITY CASCADE`);
}
