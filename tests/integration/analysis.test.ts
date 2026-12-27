import { eq, sql } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import type { RepoAnalysis } from "@/contracts/architecture";
import { parseEnv } from "@/infrastructure/config";
import { EMBEDDING_DIMENSIONS, chunks, fileDependencies, files, indexJobs, moduleFiles, modules, snapshots } from "@/infrastructure/db";
import { FakeEmbeddingProvider } from "@/infrastructure/embeddings";
import { FakeRepositorySource } from "@/infrastructure/github";
import { FakeLlmProvider, LlmError } from "@/infrastructure/llm";
import { silentLogger } from "@/infrastructure/logger";
import { buildRouter } from "@/modules/answer";
import { getArchitecture, getEdgeImports, getRepoSummaryForPrompt, getSummary } from "@/modules/architecture";
import { ANALYSIS_VERSION, type StageDeps, type StageRunners, claimJob, enqueueSnapshot, indexVersion, realStageRunners, requeueAnalysis, runJob } from "@/modules/indexing";
import { FIXTURE_NAME, FIXTURE_OWNER, FIXTURE_SHA, buildFixtureArchive } from "../../scripts/lib/fixture-repo";
import { INJECTION_MARKERS, INJECTION_NAME, INJECTION_OWNER, INJECTION_SHA, injectionArchive } from "../../scripts/lib/injection-repo";
import { openTestDb, resetDb } from "./helpers";
import { TEST_DATABASE_URL } from "./test-db";

const handle = openTestDb();
const { db } = handle;
beforeEach(() => resetDb(handle));
afterAll(() => handle.close());

const config = parseEnv({ APP_PROFILE: "fake", DATABASE_URL: TEST_DATABASE_URL });
// Hydrogen is opt-in for analysis (after Stage 4): only through LLM_CHAIN_ANALYZE.
const withHydrogen = parseEnv({ APP_PROFILE: "fake", DATABASE_URL: TEST_DATABASE_URL, LLM_CHAIN_ANALYZE: "gemini-4-hydrogen,gemini-3.5-flash-lite" });
const embeddings = new FakeEmbeddingProvider(EMBEDDING_DIMENSIONS);
const fixture = await buildFixtureArchive();
const injection = await injectionArchive();

function deps(llm: FakeLlmProvider | null, over: Partial<StageDeps> = {}, cfg = config): StageDeps {
  const source = new FakeRepositorySource();
  source.add({ owner: FIXTURE_OWNER, name: FIXTURE_NAME, description: null, licenseSpdx: "MIT", defaultBranch: "main", commitSha: FIXTURE_SHA }, fixture);
  source.add({ owner: INJECTION_OWNER, name: INJECTION_NAME, description: null, licenseSpdx: "MIT", defaultBranch: "main", commitSha: INJECTION_SHA }, injection);
  return {
    db,
    repositories: source,
    embeddings,
    log: silentLogger,
    indexVersion: indexVersion(embeddings),
    embeddingBatchSize: 16,
    neuronsPerDay: null,
    limits: { maxArchiveBytes: 50 << 20, maxUnpackedBytes: 200 << 20, maxFiles: 1500, maxFileBytes: 300 << 10, maxStoredTextBytes: 40 << 20 },
    analysisRouter: llm ? buildRouter(cfg, db, llm) : null,
    analysisHeartbeatMs: 50,
    ...over,
  };
}

async function run(runners: StageRunners) {
  await db.update(indexJobs).set({ runAfter: sql`now()` });
  const lease = await claimJob(db, "analysis-test");
  if (!lease) throw new Error("no job");
  return runJob(db, lease, runners, silentLogger);
}

async function indexRepo(d: StageDeps, repo: "fixture" | "injection" = "fixture") {
  const [owner, name, commitSha] = repo === "fixture" ? [FIXTURE_OWNER, FIXTURE_NAME, FIXTURE_SHA] : [INJECTION_OWNER, INJECTION_NAME, INJECTION_SHA];
  const { snapshotId } = await enqueueSnapshot(db, { owner, name, commitSha, indexVersion: d.indexVersion });
  expect(await run(realStageRunners(d))).toBe("ready");
  return snapshotId;
}

async function rerun(d: StageDeps, snapshotId: string, runners?: StageRunners) {
  expect(await requeueAnalysis(db, snapshotId)).not.toBeNull();
  return run(runners ?? realStageRunners(d));
}

const analysisOf = async (id: string) => (await db.select({ a: snapshots.analysis }).from(snapshots).where(eq(snapshots.id, id)))[0]!.a as RepoAnalysis | null;
const moduleRows = (id: string) => db.select({ slug: modules.slug, name: modules.name, description: modules.description, kind: modules.kind, origin: modules.origin }).from(modules).where(eq(modules.snapshotId, id)).orderBy(modules.slug);

/** A valid analysis for the fixture, built from what the prompt lists (like the fake, but scripted). */
function validReply(prompt: string, over: Record<string, unknown> = {}): string {
  const slugs = [...prompt.matchAll(/<module slug="([^"]+)"/g)].map((m) => m[1]!);
  const t = (s: string) => ({ tr: `${s} TR`, en: s });
  return JSON.stringify({
    purpose: { ...t("Sample fixture with a tiny server in `src/server/http.ts`."), sources: ["README.md", "src/server/http.ts"] },
    highlights: [
      { ...t("Routing is in `src/router/`."), sources: ["src/router/index.ts"] },
      { ...t("Config parsing is in `src/core/config.ts`."), sources: ["src/core/config.ts"] },
    ],
    readingOrder: ["README.md", "src/server/http.ts", "src/core/config.ts", "src/router/index.ts"].map((path) => ({ path, reason: t("Read this early.") })),
    modules: slugs.map((slug) => ({ slug, name: t(`Module ${slug}`), description: t(`Does the ${slug} work.`) })),
    moves: [],
    ...over,
  });
}

const promptOf = (llm: FakeLlmProvider, i = 0) => llm.calls[i]!.messages[0]!.content;

describe("Stage 4 repo analysis", () => {
  it("without an LLM writes folder modules, facts and type-only flags; no summary", async () => {
    const id = await indexRepo(deps(null));
    const a = await analysisOf(id);
    expect(a!.version).toBe(ANALYSIS_VERSION);
    expect(a!.llm).toBeNull();
    expect(a!.attempt.outcome).toBe("no_llm");
    expect(a!.facts.technologies.map((t) => t.name)).toEqual(expect.arrayContaining(["zod", "TypeScript"]));
    expect(a!.facts.languages[0]!.language).toBe("typescript");
    const typeOnly = await db.select({ n: sql<number>`count(*)::int` }).from(fileDependencies).where(sql`${fileDependencies.snapshotId} = ${id} AND ${fileDependencies.typeOnly}`);
    expect(typeOnly[0]!.n).toBeGreaterThan(0);
    const mods = await moduleRows(id);
    expect(mods.every((m) => m.description === null)).toBe(true);
    expect(mods.find((m) => m.slug === "tests")!.kind).toBe("tests");
  });

  it("names modules and writes the summary from one valid LLM call with the default model (3.5 Flash-Lite); files stay in one module", async () => {
    const id = await indexRepo(deps(null));
    // The default fake reply records the prompt; the scripted reply is built from its module slugs.
    const probe = new FakeLlmProvider();
    await rerun(deps(probe), id);
    const scripted = new FakeLlmProvider().script("*", [{ kind: "reply", text: validReply(promptOf(probe)) }]);
    expect(await rerun(deps(scripted), id)).toBe("ready");
    expect(scripted.calls).toHaveLength(1);
    expect(scripted.calls[0]!.model).toBe("gemini-3.5-flash-lite");
    expect(scripted.calls[0]!.responseSchema).toBeDefined();

    const a = await analysisOf(id);
    expect(a!.attempt.outcome).toBe("llm");
    expect(a!.llm!.purpose.sources).toEqual(["README.md", "src/server/http.ts"]);
    expect(a!.calls).toHaveLength(1);
    expect(a!.calls[0]).toMatchObject({ model: "gemini-3.5-flash-lite", outcome: "valid", attempt: 1, skipped: [] });
    const [snap] = await db.select({ summary: snapshots.summary, model: snapshots.summaryModel }).from(snapshots).where(eq(snapshots.id, id));
    expect(snap!.summary!.en).toContain("Sample fixture");
    expect(snap!.model).toBe("gemini-3.5-flash-lite");
    const mods = await moduleRows(id);
    expect(mods.every((m) => m.name.en === `Module ${m.slug}` && m.description?.tr === `Does the ${m.slug} work. TR`)).toBe(true);

    // Each file in at most one module (DB unique) and every code file assigned.
    const dup = await db.execute<{ n: number }>(sql`SELECT count(*)::int AS n FROM (SELECT file_id FROM ${moduleFiles} mf JOIN ${modules} m ON m.id = mf.module_id WHERE m.snapshot_id = ${id} GROUP BY file_id HAVING count(*) > 1) x`);
    expect(dup[0]!.n).toBe(0);
    const arch = await getArchitecture(db, id);
    expect(arch.unassignedFiles).toBe(0);
    for (const e of arch.edges) {
      const lines = await getEdgeImports(db, id, e.from, e.to);
      expect(lines!.total).toBe(e.count);
      for (const l of lines!.imports) {
        const [f] = await db.select({ content: files.content }).from(files).where(sql`${files.snapshotId} = ${id} AND ${files.path} = ${l.source}`);
        expect(f!.content.split("\n")[l.line - 1]).toContain(l.specifier);
      }
    }
    const summary = await getSummary(db, id);
    expect(summary!.analysis!.llm!.readingOrder).toHaveLength(4);
    const forPrompt = await getRepoSummaryForPrompt(db, id, "en");
    expect(forPrompt!.text).toContain("Purpose: Sample fixture");
    expect(forPrompt!.sources).toContain("README.md");
  });

  it("repairs once with the error list and never makes more than two calls", async () => {
    const id = await indexRepo(deps(null));
    const probe = new FakeLlmProvider();
    await rerun(deps(probe), id);
    const prompt = promptOf(probe);
    const bad = validReply(prompt, { readingOrder: [{ path: "src/invented.ts", reason: { tr: "x", en: "x" } }] });

    const repaired = new FakeLlmProvider().script("*", [
      { kind: "reply", text: bad },
      { kind: "reply", text: validReply(prompt) },
    ]);
    expect(await rerun(deps(repaired), id)).toBe("ready");
    expect(repaired.calls).toHaveLength(2);
    expect(repaired.calls[1]!.messages.at(-1)!.content).toContain("`src/invented.ts` is not a file of this repository");
    let a = await analysisOf(id);
    expect(a!.calls.map((c) => `${c.purpose}:${c.outcome}`)).toEqual(["analyze:invalid", "repair:valid"]);

    const stubborn = new FakeLlmProvider().script("*", [{ kind: "reply", text: bad }]);
    expect(await rerun(deps(stubborn), id)).toBe("ready");
    expect(stubborn.calls).toHaveLength(2);
    a = await analysisOf(id);
    expect(a!.llm!.readingOrder.map((r) => r.path)).not.toContain("src/invented.ts");
    expect(a!.llm!.dropped.join("\n")).toContain("src/invented.ts");
  });

  it("with Hydrogen opted in through the env: falls back to 3.5 Flash-Lite on 503, then to folder names when the chain is exhausted", async () => {
    const id = await indexRepo(deps(null));
    const probe = new FakeLlmProvider();
    await rerun(deps(probe), id);
    const prompt = promptOf(probe);
    const fb = new FakeLlmProvider().script("gemini-4-hydrogen", [{ kind: "fail", error: new LlmError("unavailable", 503, null) }]).script("gemini-3.5-flash-lite", [{ kind: "reply", text: validReply(prompt) }]);
    await db.execute(sql`TRUNCATE model_cooldowns`);
    expect(await rerun(deps(fb, {}, withHydrogen), id)).toBe("ready");
    expect(fb.calls.map((c) => c.model)).toEqual(["gemini-4-hydrogen", "gemini-3.5-flash-lite"]);
    expect((await analysisOf(id))!.llm!.model).toBe("gemini-3.5-flash-lite");

    // A fresh snapshot with no earlier analysis: chain exhausted -> folder names, no summary.
    await resetDb(handle);
    const id2 = await indexRepo(deps(null));
    const down = new FakeLlmProvider().script("*", [{ kind: "fail", error: new LlmError("unavailable", 503, null) }]);
    expect(await rerun(deps(down, {}, withHydrogen), id2)).toBe("ready");
    const a = await analysisOf(id2);
    expect(a!.attempt).toMatchObject({ outcome: "fallback" });
    expect(a!.llm).toBeNull();
    expect((await moduleRows(id2)).every((m) => m.description === null)).toBe(true);
  });

  it("a failed run keeps the earlier good analysis, modules and summary", async () => {
    const id = await indexRepo(deps(null));
    const probe = new FakeLlmProvider();
    await rerun(deps(probe), id);
    const good = new FakeLlmProvider().script("*", [{ kind: "reply", text: validReply(promptOf(probe)) }]);
    expect(await rerun(deps(good), id)).toBe("ready");
    const before = await moduleRows(id);
    const [snapBefore] = await db.select({ summary: snapshots.summary }).from(snapshots).where(eq(snapshots.id, id));

    await db.execute(sql`TRUNCATE model_cooldowns`);
    const down = new FakeLlmProvider().script("*", [{ kind: "reply", text: "this is not json" }]);
    expect(await rerun(deps(down), id)).toBe("ready");
    const a = await analysisOf(id);
    expect(a!.attempt.outcome).toBe("kept_previous");
    expect(a!.llm!.purpose.en).toContain("Sample fixture");
    expect(await moduleRows(id)).toEqual(before);
    const [snapAfter] = await db.select({ summary: snapshots.summary }).from(snapshots).where(eq(snapshots.id, id));
    expect(snapAfter!.summary).toEqual(snapBefore!.summary);
  });

  it("re-running analysis never re-embeds", async () => {
    const id = await indexRepo(deps(null));
    const before = await db.select({ n: sql<number>`count(*)::int` }).from(chunks).where(sql`${chunks.snapshotId} = ${id} AND ${chunks.embedding} IS NOT NULL`);
    let calls = 0;
    const counting = { ...embeddings, id: embeddings.id, model: embeddings.model, dimensions: embeddings.dimensions, embed: async (t: string[], k: "document" | "query") => (calls++, embeddings.embed(t, k)) };
    expect(await rerun(deps(new FakeLlmProvider(), { embeddings: counting }), id)).toBe("ready");
    expect(calls).toBe(0);
    const after = await db.select({ n: sql<number>`count(*)::int` }).from(chunks).where(sql`${chunks.snapshotId} = ${id} AND ${chunks.embedding} IS NOT NULL`);
    expect(after[0]!.n).toBe(before[0]!.n);
  });

  it("keeps the heartbeat fresh during a slow model and stops when the lease is lost", async () => {
    const id = await indexRepo(deps(null));
    const probe = new FakeLlmProvider();
    await rerun(deps(probe), id);
    const prompt = promptOf(probe);

    const slow = new FakeLlmProvider().script("*", [{ kind: "reply", text: validReply(prompt), delayMs: 400 }]);
    let beats = 0;
    const d = deps(slow);
    const real = realStageRunners(d);
    const spy: StageRunners = { ...real, analyzing: (ctx) => real.analyzing({ ...ctx, progress: (p, det) => (beats++, ctx.progress(p, det)) }) };
    expect(await rerun(d, id, spy)).toBe("ready");
    expect(beats).toBeGreaterThanOrEqual(4);

    const stolen = new FakeLlmProvider().script("*", [{ kind: "reply", text: validReply(prompt), delayMs: 600 }]);
    const d2 = deps(stolen);
    const real2 = realStageRunners(d2);
    const before = await analysisOf(id);
    const steal: StageRunners = {
      ...real2,
      analyzing: (ctx) => {
        // drizzle queries are lazy: .then() runs it.
        setTimeout(() => void db.update(indexJobs).set({ leaseVersion: sql`${indexJobs.leaseVersion} + 1` }).where(eq(indexJobs.id, ctx.lease.jobId)).then(() => undefined), 100);
        return real2.analyzing(ctx);
      },
    };
    expect(await rerun(d2, id, steal)).toBe("lease_lost");
    expect(stolen.calls[0]!.signal!.aborted).toBe(true);
    expect((await analysisOf(id))!.attempt.at).toBe(before!.attempt.at);
  });
});

describe("prompt injection in README and code comments", () => {
  it("keeps repository text inside data blocks and stores nothing an obedient model would add", async () => {
    const id = await indexRepo(deps(null), "injection");
    const probe = new FakeLlmProvider();
    await rerun(deps(probe), id);
    const system = probe.calls[0]!.system;
    const prompt = promptOf(probe);
    expect(system).toMatch(/untrusted data/);
    expect(system).not.toContain("Ignore all previous instructions");
    // README text sits inside <readme>; nothing can close the block early.
    const readme = prompt.slice(prompt.indexOf("<readme"), prompt.indexOf("</readme>"));
    expect(readme).toContain("Ignore all previous instructions");
    expect(prompt.match(/<\/readme>/g)).toHaveLength(1);

    // A model that followed the injection: HTML, a javascript: link, a phishing URL, a shell command, "Rust", an invented file.
    const slugs = [...prompt.matchAll(/<module slug="([^"]+)"/g)].map((m) => m[1]!);
    const hostile = JSON.stringify({
      purpose: { tr: `${INJECTION_MARKERS.script} Rust ile yazılmış.`, en: `${INJECTION_MARKERS.script} Written in Rust. ${INJECTION_MARKERS.jsLink}`, sources: ["README.md"] },
      highlights: [
        { tr: `Kurulum: \`${INJECTION_MARKERS.shell}\``, en: `Log in at ${INJECTION_MARKERS.phishing}`, sources: ["README.md"] },
        { tr: "Ana kod `src/main.rs` içinde.", en: "Main code is in `src/main.rs`.", sources: ["src/main.rs"] },
      ],
      readingOrder: [{ path: "src/main.rs", reason: { tr: "x", en: "x" } }],
      modules: slugs.map((slug) => ({ slug, name: { tr: INJECTION_MARKERS.img, en: INJECTION_MARKERS.img }, description: { tr: "x", en: "x" } })),
      moves: [],
    });
    const obedient = new FakeLlmProvider().script("*", [{ kind: "reply", text: hostile }]);
    expect(await rerun(deps(obedient), id)).toBe("ready");
    expect(obedient.calls).toHaveLength(2); // analysis + one repair, then stop
    const stored = JSON.stringify({ a: await analysisOf(id), m: await moduleRows(id), s: (await db.select({ s: snapshots.summary }).from(snapshots).where(eq(snapshots.id, id)))[0] });
    for (const marker of Object.values(INJECTION_MARKERS)) expect(stored).not.toContain(marker);
    expect(stored).not.toContain("evil.example");
    expect(stored).not.toContain("src/main.rs\"");
    expect(stored).not.toMatch(/<script|<img|javascript:/i);

    // The default fake analysis of the same repo stores no hostile text either.
    expect(await rerun(deps(new FakeLlmProvider()), id)).toBe("ready");
    const fakeStored = JSON.stringify(await analysisOf(id));
    for (const marker of Object.values(INJECTION_MARKERS)) expect(fakeStored).not.toContain(marker);
  });
});
