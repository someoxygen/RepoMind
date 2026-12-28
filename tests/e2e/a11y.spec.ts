import { readFileSync } from "node:fs";
import AxeBuilder from "@axe-core/playwright";
import type { Page } from "@playwright/test";
import { parseEnv } from "@/infrastructure/config";
import { EMBEDDING_DIMENSIONS } from "@/infrastructure/db";
import { FakeEmbeddingProvider } from "@/infrastructure/embeddings";
import { FakeRepositorySource } from "@/infrastructure/github";
import { FakeLlmProvider } from "@/infrastructure/llm";
import { silentLogger } from "@/infrastructure/logger";
import { buildRouter } from "@/modules/answer";
import { claimJob, enqueueSnapshot, indexVersion, realStageRunners, runJob } from "@/modules/indexing";
import { FIXTURE_NAME, FIXTURE_OWNER, FIXTURE_SHA, buildFixtureArchive } from "../../scripts/lib/fixture-repo";
import { TEST_DATABASE_URL } from "../integration/test-db";
import { LOCALES, THEMES, expect, expectNoHorizontalOverflow, resetDb, setTheme, test } from "./fixtures";

/**
 * Stage 5 accessibility: axe (WCAG 2.2 A/AA rules) on every main screen in
 * TR/EN x light/dark, a keyboard-only walk through the main flow, 200% zoom
 * and 320 px reflow, and clipped text. Runs on the fake fixture (no network).
 */
let snapshotId = "";
test.use({ extraHTTPHeaders: { "x-vercel-ip-country": "TR" } });

test.beforeAll(async ({ db }) => {
  await resetDb(db);
  const embeddings = new FakeEmbeddingProvider(EMBEDDING_DIMENSIONS);
  const version = indexVersion(embeddings);
  const source = new FakeRepositorySource();
  source.add({ owner: FIXTURE_OWNER, name: FIXTURE_NAME, description: "RepoMind fixture repository", licenseSpdx: null, defaultBranch: "main", commitSha: FIXTURE_SHA }, await buildFixtureArchive());
  const llm = new FakeLlmProvider().script("*", [{ kind: "reply", text: readFileSync("tests/e2e/data/fixture-analysis.json", "utf8") }]);
  const config = parseEnv({ APP_PROFILE: "fake", DATABASE_URL: TEST_DATABASE_URL, LLM_CHAIN_ANALYZE: "gemini-4-hydrogen,gemini-3.5-flash-lite" });
  const runners = realStageRunners({
    db: db.db, repositories: source, embeddings, log: silentLogger, indexVersion: version, embeddingBatchSize: 16, neuronsPerDay: null,
    limits: { maxArchiveBytes: 50 << 20, maxUnpackedBytes: 200 << 20, maxFiles: 1500, maxFileBytes: 300 << 10, maxStoredTextBytes: 40 << 20 },
    analysisRouter: buildRouter(config, db.db, llm),
  });
  const r = await enqueueSnapshot(db.db, { owner: FIXTURE_OWNER, name: FIXTURE_NAME, commitSha: FIXTURE_SHA, indexVersion: version });
  expect(await runJob(db.db, (await claimJob(db.db, "e2e-a11y"))!, runners, silentLogger)).toBe("ready");
  snapshotId = r.snapshotId;
});

const WCAG = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];

async function expectNoAxeViolations(page: Page, label: string) {
  const result = await new AxeBuilder({ page }).withTags(WCAG).analyze();
  const summary = result.violations.map((v) => `${v.id} (${v.impact}): ${v.nodes.slice(0, 3).map((n) => n.target.join(" ")).join(" | ")}`);
  expect(summary, `axe violations on ${label}`).toEqual([]);
}

/** Visible text that is cut off: wider than its box while the box hides overflow (ellipsis counts as intended). */
async function expectNoClippedText(page: Page, label: string) {
  const clipped = await page.evaluate(() => {
    const out: string[] = [];
    for (const el of Array.from(document.querySelectorAll<HTMLElement>("body *"))) {
      if (!el.childNodes.length || el.closest("pre, code, [data-testid=code-lines], .react-flow, [aria-hidden=true], .sr-only")) continue;
      const own = Array.from(el.childNodes).some((n) => n.nodeType === Node.TEXT_NODE && n.textContent!.trim());
      if (!own) continue;
      const cs = getComputedStyle(el);
      if (cs.visibility === "hidden" || cs.display === "none" || cs.textOverflow === "ellipsis") continue;
      const hides = ["hidden", "clip"].includes(cs.overflowX) || ["hidden", "clip"].includes(cs.overflowY);
      if (hides && (el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1)) out.push(`${el.tagName.toLowerCase()}: ${el.textContent!.trim().slice(0, 40)}`);
      const r = el.getBoundingClientRect();
      if (r.width && r.right > document.documentElement.clientWidth + 1) out.push(`off-screen ${el.tagName.toLowerCase()}: ${el.textContent!.trim().slice(0, 40)}`);
    }
    return out;
  });
  expect(clipped, `clipped text on ${label}`).toEqual([]);
}

async function askOnce(page: Page, question: string) {
  await page.getByTestId("ask-input").fill(question);
  await page.getByTestId("ask-input").press("Enter");
  await expect(page.getByTestId("turn").last()).toHaveAttribute("data-state", "done", { timeout: 15_000 });
}

test.describe("axe: main screens", () => {
  for (const locale of LOCALES) {
    for (const theme of THEMES) {
      test(`${locale} ${theme}: home, summary, architecture, ask with code panel, not found`, async ({ page }) => {
        await setTheme(page, theme);
        await page.emulateMedia({ colorScheme: theme });
        await page.goto(`/${locale}`);
        await expectNoAxeViolations(page, `home ${locale} ${theme}`);
        await page.goto(`/${locale}/snapshots/${snapshotId}?tab=summary`);
        await expect(page.getByTestId("summary-purpose")).toBeVisible();
        await expectNoAxeViolations(page, `summary ${locale} ${theme}`);
        await page.goto(`/${locale}/snapshots/${snapshotId}?tab=architecture`);
        await expect(page.getByTestId("architecture")).toBeVisible();
        await expect(page.getByTestId("module-list").or(page.getByTestId("architecture-graph")).first()).toBeVisible();
        await expectNoAxeViolations(page, `architecture ${locale} ${theme}`);
        await page.goto(`/${locale}/snapshots/${snapshotId}?tab=ask`);
        await askOnce(page, locale === "tr" ? "Sunucu nasıl başlıyor?" : "How does the server start?");
        await page.getByTestId("turn").last().getByTestId("citation").first().click();
        await expect(page.getByTestId("code-lines")).toBeVisible();
        await expectNoAxeViolations(page, `ask + code panel ${locale} ${theme}`);
        await page.goto(`/${locale}/no-such-page`);
        await expectNoAxeViolations(page, `not found ${locale} ${theme}`);
      });
    }
  }
});

test.describe("keyboard only", () => {
  test("skip link, tabs with arrow keys, ask, citation, code panel and back, module list", async ({ page }, info) => {
    test.skip(info.project.name !== "desktop", "keyboard flow on the desktop layout");
    await page.goto(`/en/snapshots/${snapshotId}?tab=summary`);
    await expect(page.getByTestId("summary-purpose")).toBeVisible();
    // First Tab: the skip link, which moves focus to the main content.
    await page.keyboard.press("Tab");
    await expect(page.getByRole("link", { name: "Skip to content" })).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page.locator("#main")).toBeFocused();
    // Tabs: one Tab stop, arrows move and select.
    await page.getByTestId("tab-summary").focus();
    await page.keyboard.press("ArrowLeft");
    await expect(page.getByTestId("tab-ask")).toBeFocused();
    await expect(page.getByTestId("tab-ask")).toHaveAttribute("aria-selected", "true");
    await page.keyboard.press("End");
    await expect(page.getByTestId("tab-status")).toBeFocused();
    await page.keyboard.press("Home");
    await expect(page.getByTestId("tab-ask")).toHaveAttribute("aria-selected", "true");
    expect(await page.getByRole("tab").evaluateAll((tabs) => tabs.map((t) => t.getAttribute("tabindex")))).toEqual(["0", "-1", "-1", "-1"]);
    // Ask with the keyboard only.
    for (let i = 0; i < 10 && !(await page.getByTestId("ask-input").evaluate((el) => el === document.activeElement)); i++) await page.keyboard.press("Tab");
    await expect(page.getByTestId("ask-input")).toBeFocused();
    await page.keyboard.type("How does the server start?");
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("turn").last()).toHaveAttribute("data-state", "done", { timeout: 15_000 });
    // Tab to the first citation, open it with Enter; the panel takes focus; Escape returns it.
    const cite = page.getByTestId("turn").last().getByTestId("citation").first();
    for (let i = 0; i < 40 && !(await cite.evaluate((el) => el === document.activeElement)); i++) await page.keyboard.press("Tab");
    await expect(cite).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("code-panel-close")).toBeFocused();
    await expect(page.getByTestId("code-lines")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("code-panel")).toHaveCount(0);
    await expect(cite).toBeFocused();
    // Architecture: the module list is reachable and selectable.
    await page.goto(`/en/snapshots/${snapshotId}?tab=architecture&view=list`);
    const item = page.getByTestId("module-item").first();
    await expect(item).toBeVisible();
    for (let i = 0; i < 60 && !(await item.evaluate((el) => el === document.activeElement || el.contains(document.activeElement))); i++) await page.keyboard.press("Tab");
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("module-details")).toBeVisible();
  });

  test("every interactive element shows a visible focus indicator", async ({ page }, info) => {
    test.skip(info.project.name !== "desktop", "desktop layout");
    await page.goto(`/en/snapshots/${snapshotId}?tab=summary`);
    await expect(page.getByTestId("summary-purpose")).toBeVisible();
    const missing: string[] = [];
    for (let i = 0; i < 25; i++) {
      await page.keyboard.press("Tab");
      const r = await page.evaluate(() => {
        const el = document.activeElement as HTMLElement | null;
        if (!el || el === document.body) return null;
        const cs = getComputedStyle(el);
        const ring = cs.outlineStyle !== "none" && parseFloat(cs.outlineWidth) > 0;
        const shadow = cs.boxShadow !== "none";
        return { ok: ring || shadow, name: `${el.tagName.toLowerCase()} ${(el.getAttribute("aria-label") ?? el.textContent ?? "").trim().slice(0, 30)}` };
      });
      if (r && !r.ok) missing.push(r.name);
    }
    expect(missing).toEqual([]);
  });
});

test.describe("zoom and reflow", () => {
  // 200% zoom of a 1280x800 window is a 640x400 CSS viewport; WCAG reflow asks for 320 CSS px.
  for (const size of [{ width: 640, height: 400 }, { width: 320, height: 640 }]) {
    for (const locale of LOCALES) {
      test(`${size.width}px ${locale}: no horizontal scroll or clipped text; controls stay reachable`, async ({ page }, info) => {
        test.skip(info.project.name !== "desktop", "viewport set explicitly");
        await page.setViewportSize(size);
        await page.goto(`/${locale}`);
        await expectNoHorizontalOverflow(page);
        await expectNoClippedText(page, `home ${size.width}`);
        for (const tab of ["summary", "architecture", "ask"]) {
          await page.goto(`/${locale}/snapshots/${snapshotId}?tab=${tab}`);
          await expect(page.getByTestId(`tab-${tab}`)).toHaveAttribute("aria-selected", "true");
          await page.waitForLoadState("networkidle");
          await expectNoHorizontalOverflow(page);
          await expectNoClippedText(page, `${tab} ${size.width}`);
        }
        await askOnce(page, locale === "tr" ? "Sunucu nasıl başlıyor?" : "How does the server start?");
        await page.getByTestId("turn").last().getByTestId("citation").first().click();
        await expect(page.getByTestId("code-panel-close")).toBeInViewport();
        await expectNoHorizontalOverflow(page);
      });
    }
  }
});
