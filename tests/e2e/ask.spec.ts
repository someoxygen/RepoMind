import type { Page } from "@playwright/test";
import { sql } from "drizzle-orm";
import { EMBEDDING_DIMENSIONS } from "@/infrastructure/db";
import { FakeEmbeddingProvider } from "@/infrastructure/embeddings";
import { FakeRepositorySource } from "@/infrastructure/github";
import { silentLogger } from "@/infrastructure/logger";
import { claimJob, enqueueSnapshot, indexVersion, realStageRunners, runJob } from "@/modules/indexing";
import { pacificDayStart } from "@/modules/usage";
import { INJECTION_NAME, INJECTION_OWNER, INJECTION_SHA, injectionArchive } from "../../scripts/lib/injection-repo";
import { LOCALES, THEMES, type Theme, expect, expectNoHorizontalOverflow, resetDb, setTheme, test } from "./fixtures";
import { screenshotPath } from "./screenshot-path";

/**
 * Stage 3B: Ask tab and code panel against the production build with the
 * fake LLM (no network). The server runs with LIVE_ASK_ENABLED=true and
 * REGION_CHECK=vercel; the browser sends x-vercel-ip-country (TR, or DE for
 * the region state). Screenshots: docs/screenshots/stage-3b, written only by
 * `pnpm test:e2e:screenshots stage-3b` (otherwise test-results/screenshots).
 */
let snapshotId = "";
test.use({ extraHTTPHeaders: { "x-vercel-ip-country": "TR" } });

test.beforeAll(async ({ db }) => {
  await resetDb(db);
  const embeddings = new FakeEmbeddingProvider(EMBEDDING_DIMENSIONS);
  const version = indexVersion(embeddings);
  const source = new FakeRepositorySource();
  source.add({ owner: INJECTION_OWNER, name: INJECTION_NAME, description: null, licenseSpdx: "MIT", defaultBranch: "main", commitSha: INJECTION_SHA }, await injectionArchive());
  const runners = realStageRunners({
    db: db.db, repositories: source, embeddings, log: silentLogger, indexVersion: version, embeddingBatchSize: 16, neuronsPerDay: null,
    limits: { maxArchiveBytes: 50 << 20, maxUnpackedBytes: 200 << 20, maxFiles: 1500, maxFileBytes: 300 << 10, maxStoredTextBytes: 40 << 20 },
  });
  const r = await enqueueSnapshot(db.db, { owner: INJECTION_OWNER, name: INJECTION_NAME, commitSha: INJECTION_SHA, indexVersion: version });
  expect(await runJob(db.db, (await claimJob(db.db, "e2e-ask"))!, runners, silentLogger)).toBe("ready");
  snapshotId = r.snapshotId;
  // One saved answer, shown when live answers are not available.
  const [repo] = await db.db.execute<{ repository_id: string }>(sql`SELECT repository_id FROM snapshots WHERE id = ${snapshotId}`);
  const citations = JSON.stringify([{ id: "c1", path: "src/retry.ts", startLine: 1, endLine: 4, url: `https://github.com/${INJECTION_OWNER}/${INJECTION_NAME}/blob/${INJECTION_SHA}/src/retry.ts#L1-L4` }]);
  await db.db.execute(sql`
    INSERT INTO demo_questions (repository_id, snapshot_id, position, question, saved_answer, citations, answer_model, answered_at)
    VALUES (${repo!.repository_id}, ${snapshotId}, 1,
      ${JSON.stringify({ tr: "Yeniden deneme gecikmesi nasıl hesaplanıyor?", en: "How is the retry delay computed?" })}::jsonb,
      ${JSON.stringify({ tr: "Gecikme 100 ms'den başlayıp her denemede ikiye katlanır, en fazla 10 sn [[c1]].", en: "The delay starts at 100 ms and doubles on every attempt, capped at 10 s [[c1]]." })}::jsonb,
      ${citations}::jsonb, 'gemini-3.5-flash-lite', now())`);
  // A prepared and reviewed answer (written by hand): never labelled as model output.
  await db.db.execute(sql`
    INSERT INTO demo_questions (repository_id, snapshot_id, position, question, saved_answer, citations, answer_model, answer_origin, answered_at)
    VALUES (${repo!.repository_id}, ${snapshotId}, 2,
      ${JSON.stringify({ tr: "En fazla kaç deneme yapılır?", en: "How many attempts are made at most?" })}::jsonb,
      ${JSON.stringify({ tr: "En fazla 5 deneme [[c1]].", en: "At most 5 attempts [[c1]]." })}::jsonb,
      ${citations}::jsonb, NULL, 'reviewed', now())`);
});

test.beforeEach(async ({ db }) => {
  // Each test starts with fresh quotas, cooldowns and IP limits.
  await db.db.execute(sql`TRUNCATE quota_counters, quota_reservations, usage_events, model_cooldowns, rate_limits`);
});

async function ask(page: Page, question: string) {
  await page.getByTestId("ask-input").fill(question);
  await page.getByTestId("ask-submit").click();
}

const lastTurn = (page: Page) => page.getByTestId("turn").last();

async function fillDailyQuota(db: { db: { execute: (q: ReturnType<typeof sql>) => Promise<unknown> } }) {
  const day = pacificDayStart().toISOString();
  for (const model of ["gemini-4-hydrogen", "gemini-3.5-flash-lite", "gemini-3.1-flash-lite"]) {
    await db.db.execute(sql`
      INSERT INTO quota_counters (provider, model, scope, "window", window_start, limit_requests, limit_tokens, used_requests, used_tokens)
      VALUES ('fake', ${model}, 'model', 'day', ${day}::timestamptz, 400, NULL, 100000, 1000)`); // above every configured RPD
  }
}

test.describe("Ask tab", () => {
  test("streams an answer with clickable citations; the code panel opens the cited lines with a pinned GitHub link", async ({ page }) => {
    await page.goto(`/en/snapshots/${snapshotId}`);
    await expect(page.getByTestId("tab-ask")).toHaveAttribute("aria-selected", "true");
    await expect(page.getByTestId("data-notice")).toContainText("Google's free Gemini API");
    await expect(page.getByTestId("footer-notice")).toContainText("18");
    await ask(page, "How are failed jobs retried?");
    // First request of the run warms the server (DB pool, module load).
    await expect(lastTurn(page)).toHaveAttribute("data-state", "done", { timeout: 15_000 });
    // Stage 3B review: the live chain starts at 3.5 Flash-Lite (Hydrogen is for repo analysis only).
    await expect(page.getByTestId("model-label").last()).toContainText("Model: gemini-3.5-flash-lite");
    const cite = lastTurn(page).getByTestId("citation").first();
    const path = await cite.getAttribute("data-path");
    await cite.click();
    const panel = page.getByTestId("code-panel");
    await expect(panel).toBeVisible();
    await expect(panel).toHaveAttribute("data-path", path!);
    await expect(page).toHaveURL(/[?&]file=.+&L=\d+(-\d+)?/);
    const highlighted = panel.locator("[data-highlighted]");
    // Wait for the file to load before counting (count() does not wait).
    await expect(highlighted.first()).toBeVisible();
    const link = await page.getByTestId("github-link").getAttribute("href");
    expect(link).toMatch(new RegExp(`^https://github\\.com/${INJECTION_OWNER}/${INJECTION_NAME}/blob/${INJECTION_SHA}/.+#L\\d+(-L\\d+)?$`));
    // A shared URL opens the same file and lines.
    await page.reload();
    await expect(page.getByTestId("code-panel")).toHaveAttribute("data-path", path!);
  });

  test("follow-up questions send the previous turn; history survives a reload in the same tab", async ({ page }) => {
    await page.goto(`/tr/snapshots/${snapshotId}`);
    await ask(page, "Yeniden deneme gecikmesi nasıl hesaplanıyor?");
    await expect(lastTurn(page)).toHaveAttribute("data-state", "done");
    const request = page.waitForRequest((r) => r.url().endsWith("/ask"));
    await ask(page, "Peki bu nerede çağrılıyor?");
    const body = (await request).postDataJSON() as { history: { role: string; content: string }[] };
    expect(body.history.map((h) => h.role)).toEqual(["user", "assistant"]);
    expect(body.history[0]!.content).toBe("Yeniden deneme gecikmesi nasıl hesaplanıyor?");
    await expect(lastTurn(page)).toHaveAttribute("data-state", "done");
    await page.reload();
    await expect(page.getByTestId("turn")).toHaveCount(2);
  });

  test("stop cancels the stream; retry asks again", async ({ page }) => {
    await page.goto(`/en/snapshots/${snapshotId}`);
    await ask(page, "How are failed jobs retried? [fake:slow]");
    await expect(lastTurn(page).getByTestId("answer-markdown")).toBeVisible();
    await page.getByTestId("stop").click();
    await expect(lastTurn(page)).toHaveAttribute("data-state", "cancelled");
    await expect(page.getByTestId("cancelled")).toBeVisible();
    await lastTurn(page).getByTestId("retry").click();
    await expect(lastTurn(page)).toHaveAttribute("data-state", /searching|generating/);
    await page.getByTestId("stop").click();
  });

  test("raw HTML, scripts, images and javascript: links from the model are not rendered", async ({ page }) => {
    let dialog = false;
    page.on("dialog", async (d) => {
      dialog = true;
      await d.dismiss();
    });
    await page.goto(`/en/snapshots/${snapshotId}`);
    await ask(page, "What does this project do? [fake:hostile]");
    await expect(lastTurn(page)).toHaveAttribute("data-state", "done");
    const answer = lastTurn(page).getByTestId("answer-markdown");
    expect(await answer.locator("script, img, [onerror]").count()).toBe(0);
    for (const href of await answer.locator("a").evaluateAll((as) => as.map((a) => a.getAttribute("href")))) expect(href ?? "").toMatch(/^https?:\/\//);
    expect(await answer.locator('a[href^="javascript"]').count()).toBe(0);
    await expect(answer).not.toContainText("c99");
    await expect(answer.getByTestId("citation")).toHaveCount(1);
    expect(dialog).toBe(false);
  });

  test("a mid-stream failure keeps the partial answer, labels it and offers retry", async ({ page }) => {
    await page.goto(`/tr/snapshots/${snapshotId}`);
    await ask(page, "Başarısız işler nasıl yeniden deneniyor? [fake:interrupt]");
    await expect(lastTurn(page)).toHaveAttribute("data-error", "STREAM_INTERRUPTED");
    await expect(lastTurn(page).getByTestId("ask-error")).toContainText("Yarım kaldı.");
    await expect(lastTurn(page).getByTestId("retry")).toBeVisible();
  });

  test("region closed: no model call, saved answers instead", async ({ page, db }) => {
    await page.setExtraHTTPHeaders({ "x-vercel-ip-country": "DE" });
    await page.goto(`/en/snapshots/${snapshotId}`);
    await ask(page, "How are failed jobs retried?");
    await expect(lastTurn(page)).toHaveAttribute("data-error", "REGION_UNAVAILABLE");
    await expect(page.getByTestId("saved-answers")).toContainText("How is the retry delay computed?");
    // Each saved answer says where it comes from.
    const saved = page.getByTestId("saved-answers");
    await saved.getByText("How is the retry delay computed?").click();
    await saved.getByText("How many attempts are made at most?").click();
    await expect(saved.locator("[data-origin=model]")).toHaveText("Saved model answer · gemini-3.5-flash-lite");
    await expect(saved.locator("[data-origin=reviewed]")).toHaveText("Prepared and reviewed answer");
    const [n] = await db.db.execute<{ n: number }>(sql`SELECT count(*)::int AS n FROM usage_events`);
    expect(n!.n).toBe(0);
  });

  test("daily quota used up on every model: saved answers", async ({ page, db }) => {
    await fillDailyQuota(db);
    await page.goto(`/tr/snapshots/${snapshotId}`);
    await ask(page, "Başarısız işler nasıl yeniden deneniyor?");
    await expect(lastTurn(page)).toHaveAttribute("data-error", "QUOTA_EXHAUSTED");
    await expect(page.getByTestId("saved-answers")).toBeVisible();
  });

  test("an IP gets at most 10 questions a day", async ({ page }) => {
    await page.goto(`/en/snapshots/${snapshotId}`);
    const statuses: number[] = [];
    for (let i = 0; i < 11; i++) {
      const res = await page.request.post(`/api/snapshots/${snapshotId}/ask`, { data: { question: `Question ${i} about retries?`, history: [] } });
      statuses.push(res.status());
      await res.body();
    }
    expect(statuses.slice(0, 10).every((s) => s === 200)).toBe(true);
    expect(statuses[10]).toBe(429);
  });

  test("invalid requests are refused before any work", async ({ page }) => {
    await page.goto(`/en/snapshots/${snapshotId}`);
    expect((await page.request.post(`/api/snapshots/${snapshotId}/ask`, { data: { question: "" } })).status()).toBe(400);
    expect((await page.request.post(`/api/snapshots/${snapshotId}/ask`, { data: { question: "x".repeat(1001) } })).status()).toBe(400);
    expect((await page.request.post(`/api/snapshots/00000000-0000-4000-8000-000000000000/ask`, { data: { question: "hello there" } })).status()).toBe(404);
    expect((await page.request.get(`/api/snapshots/${snapshotId}/files?path=${encodeURIComponent("../../etc/passwd")}`)).status()).toBe(404);
  });
});

/** Each state in TR/EN x light/dark; the desktop and mobile projects give both sizes. */
const STATES: { name: string; run: (page: Page, locale: "tr" | "en", db: Parameters<typeof fillDailyQuota>[0]) => Promise<void> }[] = [
  {
    name: "answer",
    run: async (page, l) => {
      await ask(page, l === "tr" ? "Başarısız işler nasıl yeniden deneniyor?" : "How are failed jobs retried?");
      await expect(lastTurn(page)).toHaveAttribute("data-state", "done");
    },
  },
  {
    name: "code-panel",
    run: async (page, l) => {
      await ask(page, l === "tr" ? "Başarısız işler nasıl yeniden deneniyor?" : "How are failed jobs retried?");
      await lastTurn(page).getByTestId("citation").first().click();
      await expect(page.getByTestId("code-lines")).toBeVisible();
    },
  },
  {
    name: "no-evidence",
    run: async (page, l) => {
      await ask(page, `${l === "tr" ? "İşler veritabanına nasıl yazılıyor?" : "How are jobs written to a database?"} [fake:noevidence]`);
      await expect(page.getByTestId("no-evidence")).toBeVisible();
    },
  },
  {
    name: "quota-full",
    run: async (page, l, db) => {
      await fillDailyQuota(db);
      await ask(page, l === "tr" ? "Başarısız işler nasıl yeniden deneniyor?" : "How are failed jobs retried?");
      await expect(page.getByTestId("saved-answers")).toContainText(l === "tr" ? "Yeniden deneme" : "retry delay");
    },
  },
  {
    name: "region-closed",
    run: async (page, l) => {
      await page.setExtraHTTPHeaders({ "x-vercel-ip-country": "GB" });
      await ask(page, l === "tr" ? "Başarısız işler nasıl yeniden deneniyor?" : "How are failed jobs retried?");
      await expect(page.getByTestId("saved-answers")).toContainText(l === "tr" ? "Yeniden deneme" : "retry delay");
    },
  },
  {
    name: "connection-lost",
    run: async (page, l) => {
      await page.route("**/ask", (route) => route.abort("internetdisconnected"));
      await ask(page, l === "tr" ? "Başarısız işler nasıl yeniden deneniyor?" : "How are failed jobs retried?");
      await expect(lastTurn(page)).toHaveAttribute("data-error", "NETWORK");
    },
  },
  {
    name: "cancelled",
    run: async (page, l) => {
      await ask(page, `${l === "tr" ? "Başarısız işler nasıl yeniden deneniyor?" : "How are failed jobs retried?"} [fake:slow]`);
      await expect(lastTurn(page).getByTestId("answer-markdown")).toBeVisible();
      await page.waitForTimeout(800);
      await page.getByTestId("stop").click();
      await expect(page.getByTestId("cancelled")).toBeVisible();
    },
  },
];

for (const state of STATES) {
  for (const locale of LOCALES) {
    for (const theme of THEMES as readonly Theme[]) {
      test(`screenshot ask ${state.name} ${locale} ${theme}`, async ({ page, db }, info) => {
        await setTheme(page, theme);
        await page.goto(`/${locale}/snapshots/${snapshotId}`);
        await page.getByTestId("ask-input").waitFor();
        await state.run(page, locale, db);
        await expectNoHorizontalOverflow(page);
        await page.screenshot({ path: screenshotPath("stage-3b", `${info.project.name}/${state.name}-${locale}-${theme}.png`), fullPage: state.name !== "code-panel" });
      });
    }
  }
}
