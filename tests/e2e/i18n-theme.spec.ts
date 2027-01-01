import { enqueueSnapshot } from "@/modules/indexing";
import { expect, settings, setTheme, test } from "./fixtures";

test.afterEach(({ consoleErrors }) => {
  expect(consoleErrors).toEqual([]);
});

test.describe("language", () => {
  test("first visit follows the browser language, unsupported languages get English", async ({ browser }) => {
    for (const [locale, expected] of [["tr-TR", "/tr"], ["de-DE", "/en"]] as const) {
      // The browser derives Accept-Language from its locale.
      const context = await browser.newContext({ locale });
      const page = await context.newPage();
      await page.goto("/");
      await expect(page).toHaveURL(new RegExp(`${expected}$`));
      await context.close();
    }
  });

  test("switching keeps page and query, sets lang, and keeps session data", async ({ page, db }) => {
    const { snapshotId } = await enqueueSnapshot(db.db, {
      owner: "repomind-fixture", name: "locale-test", commitSha: `e2e-${Date.now()}`, indexVersion: "v1|fake|1024|chunker-v1", stats: { fake: true },
    });
    await page.goto(`/tr/snapshots/${snapshotId}?tab=ask&L=10-20`);
    await expect(page.locator("html")).toHaveAttribute("lang", "tr");
    await page.evaluate(() => sessionStorage.setItem("repomind-chat", "kept"));

    await (await settings(page)).getByRole("link", { name: "English" }).click();
    await expect(page).toHaveURL(new RegExp(`/en/snapshots/${snapshotId}\\?tab=ask&L=10-20$`));
    await expect(page.locator("html")).toHaveAttribute("lang", "en");
    expect(await page.evaluate(() => sessionStorage.getItem("repomind-chat"))).toBe("kept");
  });

  test("the choice is remembered after reload and on the next visit", async ({ browser }) => {
    const context = await browser.newContext({ locale: "tr-TR" });
    const page = await context.newPage();
    await page.goto("/tr");
    await (await settings(page)).getByRole("link", { name: "English" }).click();
    await expect(page).toHaveURL(/\/en$/);
    await page.reload();
    await expect(page.locator("html")).toHaveAttribute("lang", "en");
    await page.goto("/");
    await expect(page).toHaveURL(/\/en$/);
    await context.close();
  });

  test("selector shows TR / EN text, not flags, and marks the active language", async ({ page }) => {
    await page.goto("/en");
    const s = await settings(page);
    await expect(s.getByRole("link", { name: "Türkçe" })).toHaveText(/^TR\s/);
    await expect(s.getByRole("link", { name: "English" })).toHaveAttribute("aria-current", "true");
  });
});

test.describe("theme", () => {
  test("defaults to System and follows the OS preference", async ({ page }) => {
    await page.emulateMedia({ colorScheme: "dark" });
    await page.goto("/en");
    await expect(page.locator("html")).toHaveClass(/dark/);
    await expect((await settings(page)).getByRole("radio", { name: "System" })).toHaveAttribute("aria-checked", "true");
  });

  test("choice survives reload and is applied before first paint", async ({ page }) => {
    await page.emulateMedia({ colorScheme: "light" });
    await page.goto("/en");
    await (await settings(page)).getByRole("radio", { name: "Dark" }).click();
    await expect(page.locator("html")).toHaveClass(/dark/);

    // Check the class as soon as the DOM is parsed, before React hydrates (no flash).
    await page.reload({ waitUntil: "domcontentloaded" });
    expect(await page.evaluate(() => document.documentElement.classList.contains("dark"))).toBe(true);
    await page.waitForLoadState("networkidle");
    await expect((await settings(page)).getByRole("radio", { name: "Dark" })).toHaveAttribute("aria-checked", "true");
  });

  test("is keyboard operable (arrow keys move and select)", async ({ page }) => {
    await setTheme(page, "light");
    await page.goto("/en");
    const s = await settings(page);
    await s.getByRole("radio", { name: "Light" }).focus();
    await page.keyboard.press("ArrowRight");
    await expect(page.locator("html")).toHaveClass(/dark/);
    await expect(s.getByRole("radio", { name: "Dark" })).toBeFocused();
    await expect(s.getByRole("radiogroup", { name: "Theme" })).toBeVisible();
  });

  test("keeps the current page and query when changed", async ({ page }) => {
    await setTheme(page, "light");
    await page.goto("/tr?tab=summary");
    await (await settings(page)).getByRole("radio", { name: "Koyu" }).click();
    await expect(page).toHaveURL(/\/tr\?tab=summary$/);
  });
});

test.describe("mobile menu", () => {
  test("opens with the button, closes with Escape and returns focus", async ({ page }, info) => {
    test.skip(info.project.name !== "mobile", "mobile only");
    await page.goto("/en");
    const button = page.getByTestId("mobile-menu-button");
    await expect(page.getByTestId("header-settings-mobile")).toBeHidden();
    await button.click();
    await expect(button).toHaveAttribute("aria-expanded", "true");
    await expect(page.getByTestId("header-settings-mobile").getByRole("radiogroup", { name: "Theme" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("header-settings-mobile")).toBeHidden();
    await expect(button).toBeFocused();
  });
});

test("URL form validates input and reports API errors in the page language", async ({ page, consoleErrors }, info) => {
  // A distinct client IP per test run so the per-IP submit limit does not leak between projects.
  await page.setExtraHTTPHeaders({ "x-envoy-external-address": `198.51.100.${(info.workerIndex * 7 + info.repeatEachIndex + info.retry * 3) % 250 + 1}` });
  await page.goto("/en");
  const input = page.getByLabel("GitHub repository URL");
  await input.fill("https://gitlab.com/a/b");
  await page.getByRole("button", { name: "Index repository" }).click();
  await expect(input).toHaveAttribute("aria-invalid", "true");
  await expect(page.getByRole("status").first()).toContainText("https://github.com/owner/repo");
  // The fake repository source (APP_PROFILE=fake) knows no repositories.
  await input.fill("https://github.com/honojs/hono");
  await page.getByRole("button", { name: "Index repository" }).click();
  await expect(page.getByTestId("submit-status")).toContainText("Repository not found");
  await expect(page.getByTestId("submit-status").locator("[data-error]")).toHaveAttribute("data-error", "REPO_NOT_FOUND");
  // Chromium logs the intended 404 response of POST /api/repositories; nothing else may appear.
  expect(consoleErrors).toEqual(["Failed to load resource: the server responded with a status of 404 (Not Found)"]);
  consoleErrors.length = 0;
});
