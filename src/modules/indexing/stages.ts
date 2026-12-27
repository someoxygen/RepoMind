import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import {
  type Database,
  chunks,
  fileDependencies,
  files,
  moduleFiles,
  modules,
  repositories,
  snapshots,
  usageEvents,
} from "@/infrastructure/db";
import { EmbeddingApiError, type EmbeddingProvider, estimateNeurons, estimateTokens } from "@/infrastructure/embeddings";
import { RepositoryNotFoundError, type RepositorySource } from "@/infrastructure/github";
import type { Logger } from "@/infrastructure/logger";
import { groupByFolders } from "@/modules/architecture";
import { type CounterKey, commitQuota, nextUtcMidnight, reserveQuota, utcDayStart } from "@/modules/usage";
import { type ArchiveLimits, readArchive } from "./archive/read-archive";
import { FILE_CLASS_VERSION, classifyFile } from "./classify";
import { PermanentIndexError, QuotaDeferredError } from "./errors";
import { isCodeLanguage } from "./filter";
import { Chunker } from "./parsing/chunker";
import { ImportResolver } from "./parsing/resolve-imports";
import { packBatch, paddedTokens } from "./batching";
import { type ChunkSkipReason, MAX_EMBEDDING_INPUT_CHARS, fitEmbeddingInput } from "./parsing/fit-input";
import { buildSearchText, embeddingInput, sha256 } from "./parsing/search-text";
import type { StageContext, StageRunners } from "./pipeline";
import { withLease } from "./queue";

/** Folder grouping, no LLM (Stage 2). Bump to re-run analysis alone; embeddings are untouched. */
export const ANALYSIS_VERSION = "analysis-v1|folders|no-llm";
export { MAX_EMBEDDING_INPUT_CHARS };
/** Examples kept per chunk skip reason (path:line only, no content). */
const SKIP_EXAMPLES = 5;

type SkipCounts = { counts: Partial<Record<ChunkSkipReason, number>>; examples: Partial<Record<ChunkSkipReason, string[]>> };

function countSkip(into: SkipCounts, reason: ChunkSkipReason, example: string): void {
  into.counts[reason] = (into.counts[reason] ?? 0) + 1;
  const list = (into.examples[reason] ??= []);
  if (list.length < SKIP_EXAMPLES) list.push(example);
}

export interface StageDeps {
  db: Database;
  repositories: RepositorySource;
  embeddings: EmbeddingProvider;
  indexVersion: string;
  limits: ArchiveLimits;
  embeddingBatchSize: number;
  /** Daily neuron limit for the embedding provider; null = no quota (fake provider). */
  neuronsPerDay: number | null;
  log: Logger;
}

type Stats = Record<string, unknown>;

/** Merges keys into snapshots.stats in the same transaction as the stage's data. */
const mergeStats = (patch: Stats) => sql`${snapshots.stats} || ${JSON.stringify(patch)}::jsonb`;

/** Throttles progress writes to about one per second. */
function throttled(ctx: StageContext) {
  let last = 0;
  return async (percent: number, detail: Parameters<StageContext["progress"]>[1], force = false) => {
    const now = Date.now();
    if (!force && now - last < 1_000) return;
    last = now;
    await ctx.progress(percent, detail);
  };
}

export function realStageRunners(deps: StageDeps): StageRunners {
  return {
    downloading: (ctx) => download(deps, ctx),
    parsing: (ctx) => parse(deps, ctx),
    embedding: (ctx) => embed(deps, ctx),
    analyzing: (ctx) => analyze(deps, ctx),
  };
}

// ---------------------------------------------------------------- downloading

async function download(deps: StageDeps, ctx: StageContext): Promise<void> {
  const { db } = deps;
  const [snap] = await db
    .select({ owner: repositories.owner, name: repositories.name, commitSha: snapshots.commitSha })
    .from(snapshots)
    .innerJoin(repositories, eq(repositories.id, snapshots.repositoryId))
    .where(eq(snapshots.id, ctx.lease.snapshotId));
  if (!snap) throw new PermanentIndexError("SNAPSHOT_MISSING");

  let stream: ReadableStream<Uint8Array>;
  try {
    stream = await deps.repositories.fetchArchive(snap.owner, snap.name, snap.commitSha, ctx.signal);
  } catch (error) {
    if (error instanceof RepositoryNotFoundError) throw new PermanentIndexError("REPO_NOT_FOUND");
    throw error;
  }
  const report = throttled(ctx);
  let pending: Promise<void> = Promise.resolve();
  const result = await readArchive(
    stream,
    deps.limits,
    (bytes) => {
      // Progress is byte-based: the archive size is unknown until the end.
      pending = pending.then(() => report(Math.min(95, Math.round((bytes / deps.limits.maxArchiveBytes) * 100)), { done: bytes, total: null, unit: "bytes" }));
    },
    ctx.signal,
  );
  await pending;

  const languages: Record<string, number> = {};
  for (const f of result.files) languages[f.language] = (languages[f.language] ?? 0) + 1;

  // Idempotent: replace this snapshot's files in one transaction.
  await withLease(db, ctx.lease, async (tx) => {
    await tx.delete(files).where(eq(files.snapshotId, ctx.lease.snapshotId));
    for (let i = 0; i < result.files.length; i += 200) {
      await tx.insert(files).values(
        result.files.slice(i, i + 200).map((f) => ({
          snapshotId: ctx.lease.snapshotId,
          path: f.path,
          language: f.language,
          content: f.content,
          contentHash: sha256(f.content),
          lineCount: f.lineCount,
          sizeBytes: f.sizeBytes,
          ...classifyFile(f.path),
        })),
      );
    }
    await tx
      .update(snapshots)
      .set({
        stats: mergeStats({
          files: result.files.length,
          languages,
          skipped: result.skipped,
          skippedExamples: result.skippedExamples,
          archiveBytes: result.archiveBytes,
          unpackedBytes: result.unpackedBytes,
          storedTextBytes: result.files.reduce((n, f) => n + Buffer.byteLength(f.content), 0),
        }),
        fileClassVersion: FILE_CLASS_VERSION,
      })
      .where(eq(snapshots.id, ctx.lease.snapshotId));
  });
  await ctx.progress(100, { done: result.archiveBytes, total: result.archiveBytes, unit: "bytes" });
}

// ---------------------------------------------------------------- parsing

async function parse(deps: StageDeps, ctx: StageContext): Promise<void> {
  const { db } = deps;
  const snapshotId = ctx.lease.snapshotId;
  const rows = await db
    .select({ id: files.id, path: files.path, language: files.language, content: files.content })
    .from(files)
    .where(eq(files.snapshotId, snapshotId))
    .orderBy(files.path);
  const byPath = new Map(rows.map((r) => [r.path, r]));
  const resolver = new ImportResolver(byPath.keys(), (p) => byPath.get(p)?.content);
  const chunker = new Chunker();
  const report = throttled(ctx);

  const chunkRows: (typeof chunks.$inferInsert)[] = [];
  const depRows: (typeof fileDependencies.$inferInsert)[] = [];
  const imports = { total: 0, local: 0, resolved: 0, unresolved: 0, external: 0 };
  const unresolvedExamples: string[] = [];
  const externalPackages = new Set<string>();
  let parseErrors = 0;
  const skips: SkipCounts = { counts: {}, examples: {} };
  let splitChunks = 0;

  for (const [i, file] of rows.entries()) {
    if (ctx.signal.aborted) throw ctx.signal.reason ?? new Error("aborted");
    const parsed = await chunker.parse(file.language ?? "text", file.content);
    if (parsed.parseErrors) parseErrors++;
    // Too-long chunks are split at line boundaries; a line that cannot fit alone is skipped and counted.
    const fitted = parsed.chunks.flatMap((draft) => {
      const fit = fitEmbeddingInput(file.path, draft);
      if (fit.split) splitChunks++;
      for (const skip of fit.skipped) countSkip(skips, skip.reason, `${file.path}:${skip.startLine}`);
      return fit.chunks;
    });
    for (const c of fitted) {
      const input = embeddingInput(file.path, c.parentSymbol, c.symbolName, c.content);
      chunkRows.push({
        snapshotId,
        fileId: file.id,
        symbolName: c.symbolName,
        symbolKind: c.symbolKind,
        parentSymbol: c.parentSymbol,
        startLine: c.startLine,
        endLine: c.endLine,
        content: c.content,
        contentHash: sha256(c.content),
        embeddingInputHash: sha256(input),
        searchText: buildSearchText(file.path, c.symbolName, c.content),
      });
    }
    for (const ref of parsed.imports) {
      imports.total++;
      const r = resolver.resolve(file.path, ref);
      if (r.kind === "external") {
        imports.external++;
        externalPackages.add(r.packageName);
        continue;
      }
      imports.local++;
      if (r.kind === "unresolved") {
        imports.unresolved++;
        if (unresolvedExamples.length < 20) unresolvedExamples.push(`${file.path}:${ref.line} ${ref.specifier}`);
        continue;
      }
      imports.resolved++;
      for (const target of r.targets) {
        const t = byPath.get(target);
        if (t && t.id !== file.id) depRows.push({ snapshotId, sourceFileId: file.id, targetFileId: t.id, importLine: ref.line, specifier: ref.specifier, kind: ref.kind });
      }
    }
    await report(Math.round(((i + 1) / rows.length) * 95), { done: i + 1, total: rows.length, unit: "files" });
  }

  await withLease(db, ctx.lease, async (tx) => {
    // Keep vectors of unchanged chunks when parsing re-runs (plan §7.5): no wasted embedding calls.
    const kept = await tx
      .select({ hash: chunks.embeddingInputHash, embedding: chunks.embedding })
      .from(chunks)
      .where(and(eq(chunks.snapshotId, snapshotId), sql`${chunks.embedding} IS NOT NULL`));
    const vectors = new Map(kept.map((k) => [k.hash, k.embedding]));
    await tx.delete(fileDependencies).where(eq(fileDependencies.snapshotId, snapshotId));
    await tx.delete(chunks).where(eq(chunks.snapshotId, snapshotId));
    for (let i = 0; i < chunkRows.length; i += 500) {
      await tx.insert(chunks).values(chunkRows.slice(i, i + 500).map((c) => ({ ...c, embedding: vectors.get(c.embeddingInputHash) ?? null })));
    }
    for (let i = 0; i < depRows.length; i += 1_000) {
      await tx.insert(fileDependencies).values(depRows.slice(i, i + 1_000)).onConflictDoNothing();
    }
    await tx
      .update(snapshots)
      .set({
        stats: mergeStats({
          chunks: chunkRows.length,
          imports: { ...imports, unresolvedLocalRate: imports.local ? imports.unresolved / imports.local : 0, externalPackages: externalPackages.size },
          unresolvedExamples,
          dependencies: depRows.length,
          parseErrors,
          splitChunks,
          // Replaced on every parse; the embedding stage adds provider rejections on top.
          skippedChunks: skips.counts,
          skippedChunkExamples: skips.examples,
          embeddingsKeptOnReparse: vectors.size,
        }),
      })
      .where(eq(snapshots.id, snapshotId));
  });
  await ctx.progress(100, { done: rows.length, total: rows.length, unit: "files" });
}

// ---------------------------------------------------------------- embedding

async function embed(deps: StageDeps, ctx: StageContext): Promise<void> {
  const { db, embeddings } = deps;
  const snapshotId = ctx.lease.snapshotId;
  const report = throttled(ctx);
  const [{ total } = { total: 0 }] = await db.select({ total: sql<number>`count(*)::int` }).from(chunks).where(eq(chunks.snapshotId, snapshotId));
  const counts: EmbedCounts = { cached: 0, embedded: 0, apiCalls: 0, neurons: 0, neuronsUnpadded: 0, tokensEstimated: 0, paddedTokensEstimated: 0, sizeRetries: 0 };

  for (;;) {
    if (ctx.signal.aborted) throw ctx.signal.reason ?? new Error("aborted");
    const batch = await db
      .select({ hash: chunks.embeddingInputHash, path: files.path, parent: chunks.parentSymbol, symbol: chunks.symbolName, content: chunks.content })
      .from(chunks)
      .innerJoin(files, eq(files.id, chunks.fileId))
      .where(and(eq(chunks.snapshotId, snapshotId), isNull(chunks.embedding)))
      // Shortest inputs first: the provider pads a request to its longest input,
      // so similar sizes per request waste the least (see packBatch). UTF-8 bytes
      // follow the estimate weight (CJK = 3 bytes = weight 3), unlike char counts.
      .orderBy(sql`octet_length(${files.path}) + coalesce(octet_length(${chunks.parentSymbol}), 0) + coalesce(octet_length(${chunks.symbolName}), 0) + octet_length(${chunks.content})`, chunks.embeddingInputHash)
      .limit(deps.embeddingBatchSize * 4);
    if (batch.length === 0) break;

    // Unique inputs only: identical chunks share one vector.
    const unique = new Map<string, string>();
    for (const r of batch) if (!unique.has(r.hash)) unique.set(r.hash, embeddingInput(r.path, r.parent, r.symbol, r.content));
    const packed = packBatch([...unique].map(([hash, text]) => ({ hash, text })), deps.embeddingBatchSize, embeddings.maxBatchTokens);
    const hashes = packed.map((p) => p.hash);

    // 1) Cache: the same input + index_version already embedded in any snapshot.
    const cached = await db
      .selectDistinctOn([chunks.embeddingInputHash], { hash: chunks.embeddingInputHash, embedding: chunks.embedding })
      .from(chunks)
      .innerJoin(snapshots, eq(snapshots.id, chunks.snapshotId))
      .where(and(inArray(chunks.embeddingInputHash, hashes), eq(snapshots.indexVersion, deps.indexVersion), sql`${chunks.embedding} IS NOT NULL`));
    const vectors = new Map<string, number[]>();
    for (const c of cached) if (c.embedding) vectors.set(c.hash, c.embedding);
    counts.cached += vectors.size;

    // 2) API for the rest. Inputs were fitted at parse time and requests packed to
    //    the padded budget; the provider's tokenizer is still the arbiter. If it
    //    refuses a request's size, the request is halved; an input refused alone is
    //    skipped (counted, shown in the UI) and the job goes on.
    const missing = hashes.filter((h) => !vectors.has(h));
    const rejected: string[] = [];
    const send = async (group: string[]): Promise<void> => {
      if (group.length === 0) return;
      try {
        const result = await callProvider(deps, ctx, group.map((h) => unique.get(h)!), counts);
        group.forEach((h, i) => vectors.set(h, result[i]!));
      } catch (error) {
        if (!(error instanceof EmbeddingApiError && (error.isInputTooLong || error.isBatchTooLarge))) throw error;
        // Counts only: real tokens from the refusal vs our padded estimate, to calibrate the budget.
        deps.log.warn("embedding request refused for size; halving", {
          texts: group.length,
          reason: error.isInputTooLong ? "input_too_long" : "batch_too_large",
          reportedTokens: error.reportedTokens,
          estimatedPaddedTokens: paddedTokens(group.map((h) => unique.get(h)!)),
        });
        if (group.length === 1) {
          rejected.push(group[0]!);
          return;
        }
        const mid = Math.ceil(group.length / 2);
        await send(group.slice(0, mid));
        await send(group.slice(mid));
      }
    };
    if (missing.length > 0) {
      await send(missing);
      deps.log.debug("embedding batch", { texts: missing.length, cached: hashes.length - missing.length, rejected: rejected.length });
    }

    // 3) Write this batch in its own transaction (plan §7.5): progress survives a crash.
    await withLease(db, ctx.lease, async (tx) => {
      if (rejected.length > 0) {
        const where = and(eq(chunks.snapshotId, snapshotId), inArray(chunks.embeddingInputHash, rejected), isNull(chunks.embedding));
        const examples = await tx
          .select({ path: files.path, startLine: chunks.startLine })
          .from(chunks)
          .innerJoin(files, eq(files.id, chunks.fileId))
          .where(where)
          .orderBy(files.path, chunks.startLine);
        await tx.delete(chunks).where(where);
        const removed = examples.length;
        const [row] = await tx.select({ stats: snapshots.stats }).from(snapshots).where(eq(snapshots.id, snapshotId)).for("update");
        const stats = (row?.stats ?? {}) as Record<string, unknown>;
        const skips: SkipCounts = {
          counts: { ...((stats["skippedChunks"] as SkipCounts["counts"] | undefined) ?? {}) },
          examples: structuredClone((stats["skippedChunkExamples"] as SkipCounts["examples"] | undefined) ?? {}),
        };
        for (const e of examples) countSkip(skips, "provider_rejected", `${e.path}:${e.startLine}`);
        await tx
          .update(snapshots)
          .set({ stats: mergeStats({ skippedChunks: skips.counts, skippedChunkExamples: skips.examples, chunks: Math.max(0, Number(stats["chunks"] ?? 0) - removed) }) })
          .where(eq(snapshots.id, snapshotId));
      }
      for (const [hash, vector] of vectors) {
        await tx
          .update(chunks)
          .set({ embedding: vector })
          .where(and(eq(chunks.snapshotId, snapshotId), eq(chunks.embeddingInputHash, hash), isNull(chunks.embedding)));
      }
    });
    const [{ left } = { left: 0 }] = await db
      .select({ left: sql<number>`count(*)::int` })
      .from(chunks)
      .where(and(eq(chunks.snapshotId, snapshotId), isNull(chunks.embedding)));
    await report(Math.round(((total - left) / Math.max(total, 1)) * 99), { done: total - left, total, unit: "chunks" }, true);
  }

  await withLease(db, ctx.lease, async (tx) => {
    // Counts accumulate across resumed attempts.
    await tx
      .update(snapshots)
      .set({
        stats: sql`${snapshots.stats} || jsonb_build_object('embedding', jsonb_build_object(
          'provider', ${embeddings.id}::text, 'model', ${embeddings.model}::text, 'dimensions', ${embeddings.dimensions}::int,
          'cached', coalesce((${snapshots.stats} #>> '{embedding,cached}')::int, 0) + ${counts.cached}::int,
          'embedded', coalesce((${snapshots.stats} #>> '{embedding,embedded}')::int, 0) + ${counts.embedded}::int,
          'apiCalls', coalesce((${snapshots.stats} #>> '{embedding,apiCalls}')::int, 0) + ${counts.apiCalls}::int,
          'neurons', coalesce((${snapshots.stats} #>> '{embedding,neurons}')::int, 0) + ${counts.neurons}::int,
          'neuronsUnpadded', coalesce((${snapshots.stats} #>> '{embedding,neuronsUnpadded}')::int, 0) + ${counts.neuronsUnpadded}::int,
          'paddedTokensEstimated', coalesce((${snapshots.stats} #>> '{embedding,paddedTokensEstimated}')::int, 0) + ${counts.paddedTokensEstimated}::int,
          'sizeRetries', coalesce((${snapshots.stats} #>> '{embedding,sizeRetries}')::int, 0) + ${counts.sizeRetries}::int,
          'tokensEstimated', coalesce((${snapshots.stats} #>> '{embedding,tokensEstimated}')::int, 0) + ${counts.tokensEstimated}::int))`,
      })
      .where(eq(snapshots.id, snapshotId));
  });
  await ctx.progress(100, { done: total, total, unit: "chunks" });
}

/** neurons: reserved on padded tokens (upper bound); neuronsUnpadded: the same requests on real-token estimates.
 *  Which one Cloudflare bills is not documented; compare both with the dashboard. */
type EmbedCounts = { cached: number; embedded: number; apiCalls: number; neurons: number; neuronsUnpadded: number; tokensEstimated: number; paddedTokensEstimated: number; sizeRetries: number };

/** One provider request: quota reserved before, committed and recorded after (also on error). */
async function callProvider(deps: StageDeps, ctx: StageContext, texts: string[], counts: EmbedCounts): Promise<number[][]> {
  const { db, embeddings } = deps;
  const tokens = estimateTokens(texts);
  const padded = paddedTokens(texts);
  const neurons = estimateNeurons(padded);

  let reservationId: string | null = null;
  if (deps.neuronsPerDay !== null) {
    const key: CounterKey = { provider: embeddings.id, model: embeddings.model, scope: "model", window: "day", windowStart: utcDayStart(), limitRequests: null, limitTokens: deps.neuronsPerDay };
    reservationId = await reserveQuota(db, { keys: [key], requests: 1, tokens: neurons, requestId: ctx.lease.jobId });
    if (!reservationId) throw new QuotaDeferredError(nextUtcMidnight());
  }

  const started = Date.now();
  let result;
  try {
    result = await embeddings.embed(texts, "document", ctx.signal);
  } catch (error) {
    // The request reached the provider: it counts as used (plan §5.2 rule 2-4).
    if (reservationId) await commitQuota(db, reservationId);
    await recordUsage(db, deps, ctx, { neurons, tokens, ms: Date.now() - started, status: "error" });
    counts.apiCalls++;
    counts.neurons += neurons;
    counts.neuronsUnpadded += estimateNeurons(tokens);
    if (error instanceof EmbeddingApiError && (error.isInputTooLong || error.isBatchTooLarge)) counts.sizeRetries++;
    if (error instanceof EmbeddingApiError && error.isQuota) throw new QuotaDeferredError(nextUtcMidnight());
    if (error instanceof EmbeddingApiError && /dimensions/.test(error.message)) throw new PermanentIndexError("EMBEDDING_DIMENSION_MISMATCH");
    throw error;
  }
  if (reservationId) await commitQuota(db, reservationId);
  await recordUsage(db, deps, ctx, { neurons, tokens, ms: Date.now() - started, status: "ok" });
  // Counts only (no content): lets operators audit embedding calls per job.
  counts.apiCalls++;
  counts.embedded += texts.length;
  counts.neurons += neurons;
  counts.neuronsUnpadded += estimateNeurons(tokens);
  counts.tokensEstimated += tokens;
  counts.paddedTokensEstimated += padded;
  return result.vectors;
}

async function recordUsage(db: Database, deps: StageDeps, ctx: StageContext, u: { neurons: number; tokens: number; ms: number; status: string }) {
  if (deps.embeddings.id === "fake") return;
  await db.insert(usageEvents).values({
    requestId: ctx.lease.jobId,
    operation: "embed_document",
    provider: deps.embeddings.id,
    requestedModel: deps.embeddings.model,
    usedModel: deps.embeddings.model,
    inputTokens: u.tokens,
    neurons: u.neurons,
    durationMs: u.ms,
    status: u.status,
    snapshotId: ctx.lease.snapshotId,
  });
}

// ---------------------------------------------------------------- analyzing

/** Stage 2: deterministic folder modules, summary null, no LLM call. */
async function analyze(deps: StageDeps, ctx: StageContext): Promise<void> {
  const { db } = deps;
  const snapshotId = ctx.lease.snapshotId;
  const fileRows = await db.select({ id: files.id, path: files.path, language: files.language }).from(files).where(eq(files.snapshotId, snapshotId));
  const code = fileRows.filter((f) => isCodeLanguage(f.language));
  const idToPath = new Map(fileRows.map((f) => [f.id, f.path]));
  const pathToId = new Map(fileRows.map((f) => [f.path, f.id]));
  const deps2 = await db
    .select({ s: fileDependencies.sourceFileId, t: fileDependencies.targetFileId })
    .from(fileDependencies)
    .where(eq(fileDependencies.snapshotId, snapshotId));
  const edges = deps2.flatMap((d): [string, string][] => {
    const s = idToPath.get(d.s);
    const t = idToPath.get(d.t);
    return s && t ? [[s, t]] : [];
  });
  const drafts = groupByFolders(code.map((f) => f.path), edges);

  await withLease(db, ctx.lease, async (tx) => {
    await tx.delete(modules).where(eq(modules.snapshotId, snapshotId));
    for (const m of drafts) {
      const [row] = await tx
        .insert(modules)
        .values({ snapshotId, slug: m.slug, name: m.name, description: null, pathPatterns: m.pathPatterns, origin: "folder" })
        .returning({ id: modules.id });
      const ids = m.files.map((p) => pathToId.get(p)).filter((x): x is string => !!x);
      for (let i = 0; i < ids.length; i += 1_000) {
        await tx.insert(moduleFiles).values(ids.slice(i, i + 1_000).map((fileId) => ({ moduleId: row!.id, fileId })));
      }
    }
    await tx
      .update(snapshots)
      .set({
        summary: null,
        summaryModel: null,
        analysisVersion: ANALYSIS_VERSION,
        stats: mergeStats({ modules: drafts.length, moduleSizes: Object.fromEntries(drafts.map((m) => [m.slug, m.files.length])) }),
      })
      .where(eq(snapshots.id, snapshotId));
  });
  await ctx.progress(100, { done: drafts.length, total: drafts.length, unit: "modules" });
}
