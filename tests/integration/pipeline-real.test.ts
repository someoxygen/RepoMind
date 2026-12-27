import { and, eq, sql } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { chunks, EMBEDDING_DIMENSIONS, files, indexJobs, modules, repositories, snapshots } from "@/infrastructure/db";
import { type EmbeddingProvider, FakeEmbeddingProvider } from "@/infrastructure/embeddings";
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
  runJob,
  sliceLines,
} from "@/modules/indexing";
import { reserveQuota, utcDayStart } from "@/modules/usage";
import { FIXTURE_NAME, FIXTURE_OWNER, FIXTURE_SHA, buildFixtureArchive } from "../../scripts/lib/fixture-repo";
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
  private inner = new FakeEmbeddingProvider(EMBEDDING_DIMENSIONS);
  constructor(id = "fake") {
    this.id = id;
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
