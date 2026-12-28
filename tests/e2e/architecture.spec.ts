import { readFileSync } from "node:fs";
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
import { LOCALES, THEMES, type Theme, expect, expectNoHorizontalOverflow, resetDb, setTheme, settings, test } from "./fixtures";
import { screenshotPath } from "./screenshot-path";
import { smallestDiagramText } from "../../scripts/lib/diagram-text";

/**
 * Stage 4: Summary and Architecture tabs on the sample fixture. The analysis
 * runs in-process with the fake LLM replaying a real Hydrogen analysis of the
 * fixture (tests/e2e/data/fixture-analysis.json), so no network is used.
 * Screenshots: docs/screenshots/stage-4 only via `pnpm test:e2e:screenshots stage-4`.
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
  // The fixture text was written by Hydrogen (2026-12-27); Hydrogen is opt-in for analysis, so opt in here
  // to keep the model label true to the text.
  const config = parseEnv({ APP_PROFILE: "fake", DATABASE_URL: TEST_DATABASE_URL, LLM_CHAIN_ANALYZE: "gemini-4-hydrogen,gemini-3.5-flash-lite" });
  const runners = realStageRunners({
    db: db.db, repositories: source, embeddings, log: silentLogger, indexVersion: version, embeddingBatchSize: 16, neuronsPerDay: null,
    limits: { maxArchiveBytes: 50 << 20, maxUnpackedBytes: 200 << 20, maxFiles: 1500, maxFileBytes: 300 << 10, maxStoredTextBytes: 40 << 20 },
    analysisRouter: buildRouter(config, db.db, llm),
  });
  const r = await enqueueSnapshot(db.db, { owner: FIXTURE_OWNER, name: FIXTURE_NAME, commitSha: FIXTURE_SHA, indexVersion: version });
  expect(await runJob(db.db, (await claimJob(db.db, "e2e-arch"))!, runners, silentLogger)).toBe("ready");
  expect(llm.calls).toHaveLength(1);
  snapshotId = r.snapshotId;
});

const desktop = (name: string) => name === "desktop";

test.describe("Summary tab", () => {
  test("shows purpose, highlights with sources, reading order, facts; files open in the code panel", async ({ page }) => {
    await page.goto(`/en/snapshots/${snapshotId}?tab=summary`);
    await expect(page.getByTestId("summary-purpose")).toContainText("sample project created as a fixture for RepoMind tests");
    await expect(page.getByTestId("summary-model")).toContainText("gemini-4-hydrogen");
    await expect(page.getByTestId("reading-order").locator("li")).toHaveCount(6);
    await expect(page.getByTestId("technologies")).toContainText("zod");
    await expect(page.getByTestId("languages")).toContainText("typescript");
    await page.getByTestId("reading-order").getByRole("button", { name: "src/server/http.ts" }).click();
    await expect(page.getByTestId("code-panel")).toHaveAttribute("data-path", "src/server/http.ts");
    // The panel is full screen on mobile: close it before the next click.
    await page.getByTestId("code-panel-close").click();
    // A technology opens the manifest line it was read from.
    await page.getByTestId("technologies").getByRole("button", { name: /zod/ }).click();
    await expect(page.getByTestId("code-panel")).toHaveAttribute("data-path", "package.json");
    await expect(page).toHaveURL(/[?&]file=package\.json&L=\d+/);
  });
});

test.describe("Architecture tab", () => {
  for (const width of [1280, 1440]) {
    test(`${width}px: the diagram uses the viewport width, its text is at least 11 px, no horizontal scroll`, async ({ page }, info) => {
      test.skip(!desktop(info.project.name), "wide screens");
      await page.setViewportSize({ width, height: 900 });
      await page.goto(`/en/snapshots/${snapshotId}?tab=architecture`);
      const graph = page.getByTestId("architecture-graph");
      await expect(graph.getByTestId("graph-node").first()).toBeVisible();
      await page.waitForTimeout(300); // fitView runs on the next frame
      const box = (await graph.boundingBox())!;
      expect(box.width).toBeGreaterThan(width - 40); // wider than the 1024 px page column
      const text = await smallestDiagramText(page);
      expect(text.count).toBeGreaterThan(0);
      expect(text.px, `smallest text: ${text.sample}`).toBeGreaterThanOrEqual(11);
      await expectNoHorizontalOverflow(page);
    });
  }

  test("full screen: the button opens the diagram over the page, Escape returns", async ({ page }, info) => {
    test.skip(!desktop(info.project.name), "the diagram is the desktop default");
    await page.goto(`/en/snapshots/${snapshotId}?tab=architecture`);
    const button = page.getByTestId("graph-fullscreen");
    await button.click();
    const graph = page.getByTestId("architecture-graph");
    await expect(graph).toHaveAttribute("data-fullscreen", "true");
    await expect(button).toHaveAttribute("aria-pressed", "true");
    const box = (await graph.boundingBox())!;
    const vp = page.viewportSize()!;
    expect(box.width).toBe(vp.width);
    expect(box.height).toBe(vp.height);
    expect((await smallestDiagramText(page)).px).toBeGreaterThanOrEqual(11);
    await page.keyboard.press("Escape");
    await expect(graph).not.toHaveAttribute("data-fullscreen", "true");
    await expect(button).toHaveAccessibleName("Full screen");
  });

  test("diagram hides tests by default and counts the hidden edges; the toggle shows them", async ({ page }, info) => {
    test.skip(!desktop(info.project.name), "the diagram is the desktop default");
    await page.goto(`/en/snapshots/${snapshotId}?tab=architecture`);
    const graph = page.getByTestId("architecture-graph");
    await expect(graph.getByTestId("graph-node")).toHaveCount(8);
    await expect(graph.locator('[data-slug="tests"]')).toHaveCount(0);
    await expect(page.getByTestId("hidden-edges")).toContainText(/\d+ dependenc(y|ies) hidden \(\d+ involves? test modules/);
    // Controlled by the URL: click, then wait for the state.
    await page.getByTestId("show-tests").click();
    await expect(page.getByTestId("show-tests")).toBeChecked();
    await expect(graph.getByTestId("graph-node")).toHaveCount(9);
    await expect(page).toHaveURL(/[?&]tests=1/);
    await expect(page.getByTestId("graph-legend")).toContainText("type-only import");
  });

  test("the whole graph fits on first open and no edge label covers a module", async ({ page }, info) => {
    test.skip(!desktop(info.project.name), "the diagram is the desktop default");
    // With tests shown, so the test edges and their labels are drawn too.
    await page.goto(`/en/snapshots/${snapshotId}?tab=architecture&tests=1`);
    const graph = page.getByTestId("architecture-graph");
    await expect(graph.getByTestId("graph-node")).toHaveCount(9);
    await expect(graph.getByTestId("edge-label").first()).toBeVisible();
    await page.waitForTimeout(300);
    const box = (await graph.boundingBox())!;
    const nodes = await graph.getByTestId("graph-node").evaluateAll((els) => els.map((e) => e.getBoundingClientRect().toJSON() as DOMRect));
    const labels = await graph.getByTestId("edge-label").evaluateAll((els) => els.map((e) => ({ id: e.getAttribute("data-edge"), r: e.getBoundingClientRect().toJSON() as DOMRect })));
    expect(labels.length).toBeGreaterThan(0);
    for (const n of nodes) {
      // Fitted: every module is inside the diagram box.
      expect(n.left >= box.x - 1 && n.right <= box.x + box.width + 1 && n.top >= box.y - 1 && n.bottom <= box.y + box.height + 1).toBe(true);
      for (const l of labels) expect(l.r.left < n.right && n.left < l.r.right && l.r.top < n.bottom && n.top < l.r.bottom, `label ${l.id} covers a module`).toBe(false);
    }
  });

  test('with tests hidden, the test module in a module panel is marked "hidden in the diagram"', async ({ page }, info) => {
    test.skip(!desktop(info.project.name), "the diagram is the desktop default");
    await page.goto(`/en/snapshots/${snapshotId}?tab=architecture&module=src-root`);
    const details = page.getByTestId("module-details");
    await expect(details.getByTestId("hidden-in-diagram")).toHaveText("hidden in the diagram");
    await page.getByTestId("show-tests").click();
    await expect(page.getByTestId("show-tests")).toBeChecked();
    await expect(details.getByTestId("hidden-in-diagram")).toHaveCount(0);
  });

  test("selecting a module highlights its links, dims the rest, lists files and edges; an edge shows its real import lines", async ({ page }, info) => {
    test.skip(!desktop(info.project.name), "diagram interaction");
    await page.goto(`/en/snapshots/${snapshotId}?tab=architecture`);
    const graph = page.getByTestId("architecture-graph");
    await graph.locator('[data-testid="graph-node"][data-slug="src-server"]').click();
    await expect(page).toHaveURL(/[?&]module=src-server/);
    await expect(graph.locator('[data-slug="src-server"]')).toHaveAttribute("data-state", "selected");
    await expect(graph.locator('[data-slug="src-core"]')).toHaveAttribute("data-state", "near");
    await expect(graph.locator('[data-slug="src-ui"]')).toHaveAttribute("data-state", "dim");
    const details = page.getByTestId("module-details");
    await expect(details.getByTestId("module-description")).toContainText("createServer");
    await details.getByTestId("module-edge").first().click();
    const lines = page.getByTestId("edge-lines");
    await expect(lines.getByTestId("edge-line").first()).toBeVisible();
    await expect(lines).toContainText("src/server/http.ts:");
    await lines.getByTestId("edge-line").first().click();
    await expect(page.getByTestId("code-panel")).toHaveAttribute("data-path", "src/server/http.ts");
    await expect(page.getByTestId("code-panel").locator("[data-highlighted]").first()).toBeVisible();
  });

  test("selection, view and tab survive a language and theme change", async ({ page }) => {
    await page.goto(`/en/snapshots/${snapshotId}?tab=architecture&view=list&module=src-core`);
    await expect(page.getByTestId("module-details")).toHaveAttribute("data-slug", "src-core");
    await (await settings(page)).getByRole("link", { name: "Türkçe" }).click();
    await expect(page).toHaveURL(/\/tr\/snapshots\/.+[?&]module=src-core/);
    await expect(page.getByTestId("tab-architecture")).toHaveAttribute("aria-selected", "true");
    await expect(page.getByTestId("module-details")).toHaveAttribute("data-slug", "src-core");
    await expect(page.getByTestId("view-list")).toHaveAttribute("aria-pressed", "true");
    const s = await settings(page);
    await s.getByRole("radio", { name: "Koyu" }).click();
    await expect(page.locator("html")).toHaveClass(/dark/);
    await expect(page.getByTestId("module-details")).toHaveAttribute("data-slug", "src-core");
    // Leaving and coming back to the tab keeps the selection (it lives in the URL).
    await page.getByTestId("tab-summary").click();
    await page.getByTestId("tab-architecture").click();
    await expect(page.getByTestId("module-details")).toHaveAttribute("data-slug", "src-core");
  });

  test("the diagram keeps its pan and zoom across tab and language changes", async ({ page }, info) => {
    test.skip(!desktop(info.project.name), "diagram viewport");
    await page.goto(`/en/snapshots/${snapshotId}?tab=architecture`);
    const viewport = page.locator(".react-flow__viewport");
    await expect(page.getByTestId("graph-node").first()).toBeVisible();
    await page.getByRole("button", { name: "Zoom in" }).click();
    await page.getByRole("button", { name: "Zoom in" }).click();
    await page.waitForTimeout(500);
    const before = await viewport.getAttribute("style");
    await page.getByTestId("tab-summary").click();
    await page.getByTestId("tab-architecture").click();
    await expect(page.getByTestId("graph-node").first()).toBeVisible();
    await expect(viewport).toHaveAttribute("style", before!);
    await (await settings(page)).getByRole("link", { name: "Türkçe" }).click();
    await expect(page.getByTestId("graph-node").first()).toBeVisible();
    await expect(page.locator(".react-flow__viewport")).toHaveAttribute("style", before!);
  });

  test("mobile defaults to the list view; it works with the keyboard and gives the same information", async ({ page }, info) => {
    test.skip(desktop(info.project.name), "mobile default");
    await page.goto(`/en/snapshots/${snapshotId}?tab=architecture`);
    await expect(page.getByTestId("view-list")).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByTestId("architecture-graph")).toHaveCount(0);
    const item = page.locator('[data-testid="module-item"][data-slug="src-server"]');
    await item.getByRole("button").first().focus();
    await page.keyboard.press("Enter");
    await expect(item.getByRole("button").first()).toHaveAttribute("aria-expanded", "true");
    await expect(page).toHaveURL(/[?&]module=src-server/);
    await expect(item.getByTestId("module-description")).toContainText("createServer");
    await item.getByTestId("module-edge").first().click();
    await expect(item.getByTestId("edge-line").first()).toBeVisible();
    await expectNoHorizontalOverflow(page);
  });

  test('"Explain this module" asks the prepared question in the Ask tab', async ({ page }) => {
    await page.goto(`/en/snapshots/${snapshotId}?tab=architecture&view=list&module=src-router`);
    await page.getByTestId("explain-module").click();
    await expect(page.getByTestId("tab-ask")).toHaveAttribute("aria-selected", "true");
    const turn = page.getByTestId("turn").last();
    await expect(turn).toContainText('Explain the "Request Routing Module" module (src/router/**)');
    await expect(turn).toHaveAttribute("data-state", "done", { timeout: 15_000 });
  });
});

const VIEWS = [
  { name: "summary", query: "tab=summary" },
  { name: "architecture", query: "tab=architecture" },
  { name: "architecture-selected", query: "tab=architecture&module=src-core" },
  { name: "architecture-list", query: "tab=architecture&view=list&module=src-server" },
] as const;

for (const view of VIEWS) {
  for (const locale of LOCALES) {
    for (const theme of THEMES as readonly Theme[]) {
      test(`screenshot ${view.name} ${locale} ${theme}`, async ({ page }, info) => {
        await setTheme(page, theme);
        await page.goto(`/${locale}/snapshots/${snapshotId}?${view.query}`);
        await expect(page.getByTestId(view.name === "summary" ? "summary" : "architecture")).toBeVisible();
        if (view.name !== "summary" && !(view.name === "architecture-list") && desktop(info.project.name)) await expect(page.getByTestId("graph-node").first()).toBeVisible();
        if (view.name !== "summary" && (view.name === "architecture-list" || !desktop(info.project.name))) await expect(page.getByTestId("module-list")).toBeVisible();
        await page.waitForTimeout(400);
        await expectNoHorizontalOverflow(page);
        await page.screenshot({ path: screenshotPath("stage-4", `${info.project.name}/${view.name}-${locale}-${theme}.png`), fullPage: true });
      });
    }
  }
}
