import { and, eq, sql } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { chunks, EMBEDDING_DIMENSIONS, files, indexJobs, modules, repositories, snapshots } from "@/infrastructure/db";
import { EmbeddingApiError, type EmbeddingProvider, FakeEmbeddingProvider } from "@/infrastructure/embeddings";
import { FakeRepositorySource } from "@/infrastructure/github";
import { createLogger, silentLogger } from "@/infrastructure/logger";
import {
  ANALYSIS_VERSION,
  type JobOutcome,
  type StageContext,
  type StageDeps,
  type StageRunners,
  claimJob,
  cleanupSnapshots,
  enqueueSnapshot,
  indexVersion,
  realStageRunners,
  requeueAnalysis,
  requeueJob,
  runJob,
  sliceLines,
} from "@/modules/indexing";
import { reserveQuota, utcDayStart } from "@/modules/usage";
import { FIXTURE_NAME, FIXTURE_OWNER, FIXTURE_SHA, buildFixtureArchive, fixtureEntries } from "../../scripts/lib/fixture-repo";
import { buildTarGz } from "../../scripts/lib/tar";
import { openTestDb, resetDb } from "./helpers";

const handle = openTestDb();
const { db } = handle;
beforeEach(() => resetDb(handle));
afterAll(() => handle.close());

/** Wraps the fake provider and records every API call (the "Neuron meter" of these tests). */
class CountingEmbeddings implements EmbeddingProvider {
  readonly id: string;
  readonly model = "fake-hash-embedding";
  readonly dimensions = EMBEDDING_DIMENSIONS;
  calls = 0;
  texts: string[] = [];
  private inner: FakeEmbeddingProvider;
  constructor(id = "fake", rejectAbove?: number) {
    this.id = id;
    this.inner = new FakeEmbeddingProvider(EMBEDDING_DIMENSIONS, { rejectAbove });
  }
  async embed(texts: string[], kind: "document" | "query") {
    this.calls++;
    this.texts.push(...texts);
    return this.inner.embed(texts, kind);
  }
}

const archive = await buildFixtureArchive();

function deps(embeddings: EmbeddingProvider, overrides: Partial<StageDeps> = {}): StageDeps {
  const source = new FakeRepositorySource();
  source.add({ owner: FIXTURE_OWNER, name: FIXTURE_NAME, description: null, licenseSpdx: "MIT", defaultBranch: "main", commitSha: FIXTURE_SHA }, archive);
  source.add({ owner: FIXTURE_OWNER, name: FIXTURE_NAME, description: null, licenseSpdx: "MIT", defaultBranch: "main", commitSha: `${FIXTURE_SHA}-b` }, archive);
  return {
    db,
    repositories: source,
    embeddings,
    log: silentLogger,
    indexVersion: indexVersion(embeddings),
    embeddingBatchSize: 8,
    neuronsPerDay: null,
    limits: { maxArchiveBytes: 50 << 20, maxUnpackedBytes: 200 << 20, maxFiles: 1500, maxFileBytes: 300 << 10, maxStoredTextBytes: 40 << 20 },
    ...overrides,
  };
}

async function enqueue(d: StageDeps, sha = FIXTURE_SHA) {
  return enqueueSnapshot(db, { owner: FIXTURE_OWNER, name: FIXTURE_NAME, commitSha: sha, indexVersion: d.indexVersion });
}

async function runOnce(runners: StageRunners, signal?: AbortSignal): Promise<JobOutcome> {
  await db.update(indexJobs).set({ runAfter: sql`now()` }); // skip backoff in tests
  const lease = await claimJob(db, "test-worker");
  if (!lease) throw new Error("no job to claim");
  return runJob(db, lease, runners, process.env.DEBUG_PIPELINE ? createLogger("debug", {}) : silentLogger, signal);
}

/** Integrity snapshot of everything the pipeline wrote, to compare clean vs interrupted runs. */
async function state(snapshotId: string) {
  const [counts] = await db.execute<{ files: number; chunks: number; distinct_chunks: number; embedded: number; deps: number; modules: number; module_files: number }>(sql`
    SELECT (SELECT count(*)::int FROM files WHERE snapshot_id = ${snapshotId}) AS files,
           (SELECT count(*)::int FROM chunks WHERE snapshot_id = ${snapshotId}) AS chunks,
           (SELECT count(DISTINCT (file_id, start_line, end_line, content_hash))::int FROM chunks WHERE snapshot_id = ${snapshotId}) AS distinct_chunks,
           (SELECT count(*)::int FROM chunks WHERE snapshot_id = ${snapshotId} AND embedding IS NOT NULL) AS embedded,
           (SELECT count(*)::int FROM file_dependencies WHERE snapshot_id = ${snapshotId}) AS deps,
           (SELECT count(*)::int FROM modules WHERE snapshot_id = ${snapshotId}) AS modules,
           (SELECT count(*)::int FROM module_files mf JOIN modules m ON m.id = mf.module_id WHERE m.snapshot_id = ${snapshotId}) AS module_files`);
  const [snap] = await db.select().from(snapshots).where(eq(snapshots.id, snapshotId));
  return { counts: counts!, snap: snap! };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- tests read free-form stats JSON
const statsOf = (snap: { stats: unknown }) => snap.stats as Record<string, any>;

const uniqueInputs = async (snapshotId: string) =>
  (await db.execute<{ n: number }>(sql`SELECT count(DISTINCT embedding_input_hash)::int AS n FROM chunks WHERE snapshot_id = ${snapshotId}`))[0]!.n;

describe("real pipeline on the fixture repository", () => {
  it("indexes end to end: files, exact chunk ranges, embeddings, dependencies, folder modules, no LLM summary", async () => {
    const emb = new CountingEmbeddings();
    const d = deps(emb);
    const { snapshotId } = await enqueue(d);
    expect(await runOnce(realStageRunners(d))).toBe("ready");

    const { counts, snap } = await state(snapshotId);
    expect(snap.status).toBe("ready");
    expect(counts.files).toBeGreaterThan(20);
    expect(counts.chunks).toBe(counts.distinct_chunks);
    expect(counts.embedded).toBe(counts.chunks);
    expect(counts.deps).toBeGreaterThan(5);
    expect(counts.module_files).toBeGreaterThan(0);
    expect(snap.summary).toBeNull();
    expect(snap.analysisVersion).toBe(ANALYSIS_VERSION);
    expect(emb.texts.length).toBe(await uniqueInputs(snapshotId)); // each unique input embedded once
    const stats = statsOf(snap);
    expect(stats.skipped).toMatchObject({ secret: 1, dependency_dir: 1, symlink: 1 });
    expect(stats.imports.unresolved).toBeGreaterThan(0);
    expect(Object.keys(stats.durationsMs).sort()).toEqual(["analyzing", "downloading", "embedding", "parsing"]);

    // Every chunk's content is exactly its 1-based line range of the stored file.
    const rows = await db.select({ content: chunks.content, start: chunks.startLine, end: chunks.endLine, file: files.content }).from(chunks).innerJoin(files, eq(files.id, chunks.fileId)).where(eq(chunks.snapshotId, snapshotId));
    for (const r of rows) expect(r.content).toBe(sliceLines(r.file, r.start, r.end));

    const mods = await db.select({ slug: modules.slug, origin: modules.origin, description: modules.description }).from(modules).where(eq(modules.snapshotId, snapshotId));
    expect(mods.every((m) => m.origin === "folder" && m.description === null)).toBe(true);
  });

  const STAGES = ["downloading", "parsing", "embedding", "analyzing"] as const;

  for (const stage of STAGES) {
    it(`interrupting during ${stage} and restarting leaves no duplicates and wastes no embedding calls`, async () => {
      // Reference: a clean run in a separate snapshot of the same content.
      const refEmb = new CountingEmbeddings();
      const refDeps = deps(refEmb);
      const ref = await enqueue(refDeps, `${FIXTURE_SHA}-b`);
      expect(await runOnce(realStageRunners(refDeps))).toBe("ready");
      const expected = (await state(ref.snapshotId)).counts;
      await db.delete(snapshots).where(eq(snapshots.id, ref.snapshotId)); // no cache hits from the reference

      const emb = new CountingEmbeddings();
      const d = deps(emb);
      const { snapshotId, jobId } = await enqueue(d);
      const real = realStageRunners(d);
      const stop = new AbortController();
      let interrupted = false;
      const runners: StageRunners = {
        ...real,
        [stage]: async (ctx: StageContext) =>
          real[stage]({
            ...ctx,
            signal: stop.signal,
            progress: async (p, detail) => {
              await ctx.progress(p, detail);
              // Graceful shutdown (SIGTERM) arrives in the middle of the stage.
              if (!interrupted) {
                interrupted = true;
                stop.abort(new Error("SIGTERM"));
                if (stage === "analyzing") throw new Error("SIGTERM"); // analyzing reports progress only after its write
              }
            },
          }),
      };
      expect(await runOnce(runners, stop.signal)).toBe("released");
      expect(interrupted).toBe(true);

      const [job] = await db.select().from(indexJobs).where(eq(indexJobs.id, jobId));
      expect(job).toMatchObject({ status: "queued", attempts: 0 }); // shutdown does not spend an attempt

      expect(await runOnce(real)).toBe("ready");
      const { counts } = await state(snapshotId);
      expect(counts).toEqual(expected);
      expect(counts.chunks).toBe(counts.distinct_chunks);
      // No wasted calls: every unique input was sent to the provider exactly once across both attempts.
      expect(emb.texts.length).toBe(await uniqueInputs(snapshotId));
      expect(new Set(emb.texts).size).toBe(emb.texts.length);
    });
  }

  it("a transient failure in embedding resumes after the last written batch", async () => {
    const emb = new CountingEmbeddings();
    let failNext = false;
    const flaky: EmbeddingProvider = {
      id: emb.id,
      model: emb.model,
      dimensions: emb.dimensions,
      embed: async (texts, kind) => {
        if (failNext) {
          failNext = false;
          throw new Error("ECONNRESET");
        }
        if (emb.calls === 2) failNext = true;
        return emb.embed(texts, kind);
      },
    };
    const d = deps(flaky);
    const { snapshotId, jobId } = await enqueue(d);
    expect(await runOnce(realStageRunners(d))).toBe("retry");
    const [after] = await db.select().from(snapshots).where(eq(snapshots.id, snapshotId));
    expect(after!.lastCompletedStage).toBe("parsing");
    const embeddedBefore = (await state(snapshotId)).counts.embedded;
    expect(embeddedBefore).toBeGreaterThan(0);

    expect(await runOnce(realStageRunners(d))).toBe("ready");
    expect(emb.texts.length).toBe(await uniqueInputs(snapshotId));
    const [job] = await db.select().from(indexJobs).where(eq(indexJobs.id, jobId));
    expect(job!.attempts).toBe(2);
  });

  it("reuses embeddings across snapshots with the same index_version (no API calls)", async () => {
    const first = new CountingEmbeddings();
    const d1 = deps(first);
    await enqueue(d1);
    expect(await runOnce(realStageRunners(d1))).toBe("ready");

    const second = new CountingEmbeddings();
    const d2 = deps(second);
    const { snapshotId } = await enqueue(d2, `${FIXTURE_SHA}-b`);
    expect(await runOnce(realStageRunners(d2))).toBe("ready");
    expect(second.calls).toBe(0);
    const [snap] = await db.select().from(snapshots).where(eq(snapshots.id, snapshotId));
    expect(statsOf(snap!).embedding).toMatchObject({ apiCalls: 0, embedded: 0 });
  });

  it("re-parsing keeps existing vectors; re-running analysis alone never touches embeddings", async () => {
    const emb = new CountingEmbeddings();
    const d = deps(emb);
    const { snapshotId } = await enqueue(d);
    expect(await runOnce(realStageRunners(d))).toBe("ready");
    const callsAfterFirst = emb.calls;

    // Retry from parsing (as after a crash right after downloading).
    await db.update(snapshots).set({ lastCompletedStage: "downloading", status: "parsing" }).where(eq(snapshots.id, snapshotId));
    await db.update(indexJobs).set({ status: "queued" });
    expect(await runOnce(realStageRunners(d))).toBe("ready");
    expect(emb.calls).toBe(callsAfterFirst);
    expect((await state(snapshotId)).counts.embedded).toBe((await state(snapshotId)).counts.chunks);

    // Analysis only.
    await db.update(snapshots).set({ analysisVersion: "old" }).where(eq(snapshots.id, snapshotId));
    const ran: string[] = [];
    const real = realStageRunners(d);
    const spy: StageRunners = {
      downloading: async (c) => (ran.push("downloading"), real.downloading(c)),
      parsing: async (c) => (ran.push("parsing"), real.parsing(c)),
      embedding: async (c) => (ran.push("embedding"), real.embedding(c)),
      analyzing: async (c) => (ran.push("analyzing"), real.analyzing(c)),
    };
    expect(await requeueAnalysis(db, snapshotId)).not.toBeNull();
    expect(await runOnce(spy)).toBe("ready");
    expect(ran).toEqual(["analyzing"]);
    expect(emb.calls).toBe(callsAfterFirst);
    const [snap] = await db.select().from(snapshots).where(eq(snapshots.id, snapshotId));
    expect(snap!.analysisVersion).toBe(ANALYSIS_VERSION);
  });

  it("defers the job until the UTC reset when the neuron quota is used up, without an API call or a spent attempt", async () => {
    const emb = new CountingEmbeddings("cloudflare");
    const d = deps(emb, { neuronsPerDay: 0 });
    const { snapshotId, jobId } = await enqueue(d);
    expect(await runOnce(realStageRunners(d))).toBe("deferred");
    expect(emb.calls).toBe(0);
    const [job] = await db.select().from(indexJobs).where(eq(indexJobs.id, jobId));
    expect(job).toMatchObject({ status: "queued", attempts: 0, errorCode: "EMBEDDING_QUOTA" });
    expect(job!.runAfter.getTime()).toBe(utcDayStart().getTime() + 86_400_000);
    const [snap] = await db.select().from(snapshots).where(eq(snapshots.id, snapshotId));
    expect(snap!.lastCompletedStage).toBe("parsing");
  });

  it("records neuron usage per call for a non-fake provider", async () => {
    const emb = new CountingEmbeddings("cloudflare");
    const d = deps(emb, { neuronsPerDay: 1_000_000 });
    await enqueue(d);
    expect(await runOnce(realStageRunners(d))).toBe("ready");
    const [u] = await db.execute<{ calls: number; neurons: number }>(sql`SELECT count(*)::int AS calls, sum(neurons)::int AS neurons FROM usage_events WHERE operation = 'embed_document'`);
    const [c] = await db.execute<{ used_tokens: number; reserved_tokens: number }>(sql`SELECT used_tokens, reserved_tokens FROM quota_counters WHERE provider = 'cloudflare'`);
    expect(u!.calls).toBe(emb.calls);
    expect(c!.used_tokens).toBe(u!.neurons);
    expect(c!.reserved_tokens).toBe(0);
  });
});

describe("over-long embedding inputs never stop the job", () => {
  const LONG_SHA = `${FIXTURE_SHA}-long`;
  // Line 4 is a 4,500-char CJK line (under the 5,000-char minified rule, weight 13,500 > 12,000).
  const zhLines = ["# 指南", "", "第一段说明。", "说明".repeat(2_250), "", "最后一段。", "## End", "Done.", ...Array.from({ length: 40 }, (_, i) => `第 ${i} 行。`)]; // enough lines to stay under the minified rule
  const bigLines = Array.from({ length: 400 }, (_, i) => `说明文字 ${i} ${"数据".repeat(50)}`); // ~310 weight per line

  async function longDeps(embeddings: EmbeddingProvider) {
    const entries = [...fixtureEntries(), { name: "repomind-fixture-sample-repo-f1x7ure/docs/zh.md", content: zhLines.join("\n") + "\n" }, { name: "repomind-fixture-sample-repo-f1x7ure/docs/big.txt", content: bigLines.join("\n") + "\n" }];
    const source = new FakeRepositorySource();
    source.add({ owner: FIXTURE_OWNER, name: FIXTURE_NAME, description: null, licenseSpdx: "MIT", defaultBranch: "main", commitSha: LONG_SHA }, await buildTarGz(entries));
    return deps(embeddings, { repositories: source });
  }

  it("splits long chunks at line boundaries and skips only a line that cannot fit, with counts in stats", async () => {
    const emb = new CountingEmbeddings();
    const d = await longDeps(emb);
    const { snapshotId } = await enqueue(d, LONG_SHA);
    expect(await runOnce(realStageRunners(d))).toBe("ready");

    const rows = await db
      .select({ path: files.path, content: files.content, start: chunks.startLine, end: chunks.endLine, text: chunks.content })
      .from(chunks)
      .innerJoin(files, eq(files.id, chunks.fileId))
      .where(eq(chunks.snapshotId, snapshotId));
    const zh = rows.filter((r) => r.path === "docs/zh.md");
    expect(zh.length).toBeGreaterThan(0);
    // Line 4 is not in any chunk; everything else of the file still is.
    for (const r of zh) expect(4 >= r.start && 4 <= r.end).toBe(false);
    expect(zh.some((r) => r.start <= 3 && r.end >= 3)).toBe(true);
    expect(zh.some((r) => r.start <= 6 && r.end >= 6)).toBe(true);
    for (const r of rows) expect(r.text).toBe(sliceLines(r.content, r.start, r.end));
    // big.txt windows (60 lines * ~310 weight) exceed the weight limit and were split, not skipped.
    const big = rows.filter((r) => r.path === "docs/big.txt");
    expect(big.length).toBeGreaterThan(Math.ceil(400 / 60));

    const [snap] = await db.select().from(snapshots).where(eq(snapshots.id, snapshotId));
    const st = statsOf(snap!);
    expect(st.skippedChunks).toEqual({ line_too_long: 1 });
    expect(st.skippedChunkExamples).toEqual({ line_too_long: ["docs/zh.md:4"] });
    expect(st.splitChunks).toBeGreaterThan(0);
    expect(st.chunks).toBe(rows.length);
    expect(emb.texts.every((t) => t.length > 0)).toBe(true);
  });

  it("isolates an input the provider rejects as too long, skips only that chunk and finishes", async () => {
    // Reference run to learn the longest embedding input, then reject exactly the inputs above it - 1.
    const ref = new CountingEmbeddings();
    const d0 = deps(ref);
    const { snapshotId: refId } = await enqueue(d0);
    expect(await runOnce(realStageRunners(d0))).toBe("ready");
    const longest = Math.max(...ref.texts.map((t) => t.length));
    const rejectedCount = ref.texts.filter((t) => t.length > longest - 1).length;
    expect(rejectedCount).toBe(1);

    const emb = new CountingEmbeddings("strict", longest - 1); // different index_version: no cache reuse
    const d = deps(emb);
    const { snapshotId, jobId } = await enqueue(d, `${FIXTURE_SHA}-b`);
    expect(await runOnce(realStageRunners(d))).toBe("ready");

    const [snap] = await db.select().from(snapshots).where(eq(snapshots.id, snapshotId));
    const st = statsOf(snap!);
    expect(st.skippedChunks).toEqual({ provider_rejected: 1 });
    expect(st.skippedChunkExamples.provider_rejected).toHaveLength(1);
    const { counts } = await state(snapshotId);
    expect(counts.chunks).toBe(st.chunks);
    expect(counts.embedded).toBe(counts.chunks);
    const [refSnap] = await db.select().from(snapshots).where(eq(snapshots.id, refId));
    expect(st.chunks).toBe(statsOf(refSnap!).chunks - 1);
    const [job] = await db.select().from(indexJobs).where(eq(indexJobs.id, jobId));
    expect(job!.attempts).toBe(1);
    // Halving re-sends some accepted inputs, but every unique input got exactly one vector.
    expect(new Set(emb.texts).size).toBe(ref.texts.length);
  });

  it("classifies the live 400 'Sequence too long' body as input too long", async () => {
    const { CloudflareEmbeddingProvider } = await import("@/infrastructure/embeddings");
    const body = { errors: [{ message: "AiError: AiError: Sequence too long: 16803 > 8192 (req-id)", code: 8007 }], success: false, result: {}, messages: [] };
    const provider = new CloudflareEmbeddingProvider({
      accountId: "0".repeat(32), apiToken: "test", model: "@cf/baai/bge-m3", dimensions: 1024,
      fetchImpl: async () => new Response(JSON.stringify(body), { status: 400, headers: { "content-type": "application/json" } }),
    });
    const error = await provider.embed(["x"], "document").catch((e: unknown) => e);
    expect(error).toBeInstanceOf(EmbeddingApiError);
    expect((error as EmbeddingApiError).isInputTooLong).toBe(true);
    expect((error as EmbeddingApiError).codes).toEqual([8007]);
    expect((error as EmbeddingApiError).message).not.toContain("req-id");
    expect((error as EmbeddingApiError).reportedTokens).toBe(16803);
  });

  it("classifies the live 400 'Max context reached' body as a batch that is too large", async () => {
    const { CloudflareEmbeddingProvider } = await import("@/infrastructure/embeddings");
    const body = { errors: [{ message: "AiError: AiError: Max context reached 137728 tokens but model supports only 60000 (req-id)", code: 8007 }], success: false, result: {}, messages: [] };
    const provider = new CloudflareEmbeddingProvider({
      accountId: "0".repeat(32), apiToken: "test", model: "@cf/baai/bge-m3", dimensions: 1024,
      fetchImpl: async () => new Response(JSON.stringify(body), { status: 400, headers: { "content-type": "application/json" } }),
    });
    const error = (await provider.embed(["x", "y"], "document").catch((e: unknown) => e)) as EmbeddingApiError;
    expect(error.isBatchTooLarge).toBe(true);
    expect(error.isInputTooLong).toBe(false);
    expect(error.reportedTokens).toBe(137728);
    expect(error.isQuota).toBe(false);
  });
});

describe("request packing (Cloudflare pads every input to the longest one)", () => {
  /** Records each request's padded size; rejects over budget like bge-m3 ("max context reached"). */
  class PaddedEmbeddings implements EmbeddingProvider {
    readonly id = "padded";
    readonly model = "fake-hash-embedding";
    readonly dimensions = EMBEDDING_DIMENSIONS;
    requests: { texts: number; padded: number }[] = [];
    texts: string[] = [];
    private inner: FakeEmbeddingProvider;
    constructor(
      budget: number,
      readonly maxBatchTokens: number | undefined,
    ) {
      this.inner = new FakeEmbeddingProvider(EMBEDDING_DIMENSIONS, { maxBatchTokens: budget });
    }
    async embed(texts: string[], kind: "document" | "query") {
      const { paddedTokens } = await import("@/modules/indexing");
      this.requests.push({ texts: texts.length, padded: paddedTokens(texts) });
      const r = await this.inner.embed(texts, kind);
      this.texts.push(...texts);
      return r;
    }
  }

  it("packs requests under the padded budget, so none is refused", async () => {
    const emb = new PaddedEmbeddings(1_500, 1_500);
    const d = deps(emb, { embeddingBatchSize: 64 });
    const { snapshotId } = await enqueue(d);
    expect(await runOnce(realStageRunners(d))).toBe("ready");
    expect(emb.requests.every((r) => r.padded <= 1_500)).toBe(true);
    expect(new Set(emb.texts).size).toBe(emb.texts.length); // nothing re-sent
    expect(emb.texts.length).toBe(await uniqueInputs(snapshotId));
    const [snap] = await db.select().from(snapshots).where(eq(snapshots.id, snapshotId));
    expect(statsOf(snap!).embedding).toMatchObject({ sizeRetries: 0, apiCalls: emb.requests.length });
    expect(statsOf(snap!).embedding.paddedTokensEstimated).toBeGreaterThanOrEqual(statsOf(snap!).embedding.tokensEstimated);
  });

  it("halves a request the provider refuses as too large and still finishes in one attempt", async () => {
    const emb = new PaddedEmbeddings(1_500, undefined); // the stage does not know the limit
    const d = deps(emb, { embeddingBatchSize: 64 });
    const { snapshotId, jobId } = await enqueue(d);
    expect(await runOnce(realStageRunners(d))).toBe("ready");
    const { counts } = await state(snapshotId);
    expect(counts.embedded).toBe(counts.chunks);
    const [snap] = await db.select().from(snapshots).where(eq(snapshots.id, snapshotId));
    expect(statsOf(snap!).embedding.sizeRetries).toBeGreaterThan(0);
    expect(statsOf(snap!).skippedChunks).toEqual({});
    const [job] = await db.select().from(indexJobs).where(eq(indexJobs.id, jobId));
    expect(job!.attempts).toBe(1);
  });
});

describe("job:retry", () => {
  it("restarts a failed job's attempts, resumes after the last stage, and keeps embeddings", async () => {
    const emb = new CountingEmbeddings();
    let broken = true;
    const flaky: EmbeddingProvider = { id: emb.id, model: emb.model, dimensions: emb.dimensions, embed: async (t, k) => { if (broken && emb.calls >= 1) throw new Error("ECONNRESET"); return emb.embed(t, k); } };
    const d = deps(flaky);
    const { snapshotId, jobId } = await enqueue(d);
    for (let i = 0; i < 3; i++) await runOnce(realStageRunners(d));
    const [failed] = await db.select().from(snapshots).where(eq(snapshots.id, snapshotId));
    expect(failed!.status).toBe("failed");
    const embeddedBefore = (await state(snapshotId)).counts.embedded;
    expect(embeddedBefore).toBeGreaterThan(0);

    expect(await requeueJob(db, snapshotId)).toEqual({ jobId, resumeAfter: "parsing" });
    broken = false;
    const sentBefore = emb.texts.length;
    expect(await runOnce(realStageRunners(d))).toBe("ready");
    expect(emb.texts.length - sentBefore).toBe((await uniqueInputs(snapshotId)) - embeddedBefore); // no re-embedding
    const [job] = await db.select().from(indexJobs).where(eq(indexJobs.id, jobId));
    expect(job!.attempts).toBe(1);
    expect(await requeueJob(db, snapshotId)).toEqual({ error: "ready" });
  });

  it("--from downloading starts over from the archive", async () => {
    const d = deps(new CountingEmbeddings(), { embeddings: { id: "x", model: "m", dimensions: EMBEDDING_DIMENSIONS, embed: async () => { throw new Error("ECONNRESET"); } } });
    const { snapshotId } = await enqueue(d);
    await runOnce(realStageRunners(d));
    expect(await requeueJob(db, snapshotId, "downloading")).toMatchObject({ resumeAfter: null });
    const [snap] = await db.select().from(snapshots).where(eq(snapshots.id, snapshotId));
    expect(snap!.lastCompletedStage).toBeNull();
    expect(snap!.status).toBe("queued");
  });
});

describe("quota reservations", () => {
  it("never lets concurrent reservations exceed the limit", async () => {
    const key = { provider: "cloudflare", model: "bge-m3", scope: "model", window: "day" as const, windowStart: utcDayStart(), limitRequests: null, limitTokens: 100 };
    const results = await Promise.all(Array.from({ length: 25 }, (_, i) => reserveQuota(db, { keys: [key], requests: 1, tokens: 10, requestId: `r${i}` })));
    expect(results.filter(Boolean)).toHaveLength(10);
  });
});

describe("db:cleanup", () => {
  it("is a dry run by default, never deletes demo snapshots, and deletes only with confirm", async () => {
    const d = deps(new CountingEmbeddings());
    const old = await enqueueSnapshot(db, { owner: "someone", name: "old", commitSha: "a", indexVersion: d.indexVersion });
    const demo = await enqueueSnapshot(db, { owner: "honojs", name: "hono", commitSha: "b", indexVersion: d.indexVersion, isDemo: true });
    const fresh = await enqueueSnapshot(db, { owner: "someone", name: "fresh", commitSha: "c", indexVersion: d.indexVersion });
    await db.update(snapshots).set({ lastUsedAt: sql`now() - interval '40 days'` }).where(sql`${snapshots.id} IN (${old.snapshotId}, ${demo.snapshotId})`);

    const dry = await cleanupSnapshots(db, { days: 30, confirm: false });
    expect(dry.candidates.map((c) => c.snapshotId)).toEqual([old.snapshotId]);
    expect(dry.deleted).toBe(0);
    expect(await db.select().from(snapshots)).toHaveLength(3);

    const real = await cleanupSnapshots(db, { days: 30, confirm: true });
    expect(real.deleted).toBe(1);
    const left = (await db.select({ id: snapshots.id }).from(snapshots)).map((s) => s.id).sort();
    expect(left).toEqual([demo.snapshotId, fresh.snapshotId].sort());
    expect(await db.select().from(repositories).where(and(eq(repositories.owner, "someone"), eq(repositories.name, "old")))).toHaveLength(0);
  });
});
