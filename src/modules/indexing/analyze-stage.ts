import { and, eq, inArray, sql } from "drizzle-orm";
import type { RepoAnalysis } from "@/contracts/architecture";
import { type Database, chunks, fileDependencies, files, moduleFiles, modules, repositories, snapshots } from "@/infrastructure/db";
import type { ModelRouter } from "@/infrastructure/llm";
import type { Logger } from "@/infrastructure/logger";
import {
  ANALYZE_PROMPT_VERSION,
  type AnalysisRun,
  type AnalysisContext,
  type AnalysisPromptInput,
  type ModuleDraft,
  applyMoves,
  groupByFolders,
  isTypeOnlyImport,
  moduleGraph,
  pythonTypeCheckingLines,
  repoFacts,
  runRepoAnalysis,
} from "@/modules/architecture";
import { isCodeLanguage } from "./filter";
import type { StageContext } from "./pipeline";
import { withLease } from "./queue";

/**
 * Stage 4 analyzing step. Deterministic: folder modules, type-only imports,
 * technologies, entry points, languages. Then the analyze chain (Hydrogen ->
 * 3.5 Flash-Lite) names and describes the modules and writes the summary and
 * reading order; without it (no router, chain exhausted, invalid output)
 * modules keep folder names. A failed LLM run never replaces an earlier good
 * analysis of the same snapshot. Embeddings are never touched.
 */
export const ANALYSIS_VERSION = `analysis-v2|facts-v1|${ANALYZE_PROMPT_VERSION}`;

/** The worker heartbeat must stay fresher than STALE_AFTER_SECONDS (120 s) while Hydrogen thinks for ~2 min. */
export const ANALYSIS_HEARTBEAT_MS = 20_000;

export interface AnalyzeDeps {
  db: Database;
  log: Logger;
  /** The analyze chain; null = folder names only (Stage 2 behaviour, tests without an LLM). */
  analysisRouter?: ModelRouter | null;
  /** Heartbeat interval during the LLM call (tests shorten it). */
  heartbeatMs?: number;
}

type Draft = ModuleDraft;

/** Deterministic part of the analysis: no LLM, no writes. Used by the stage and `pnpm analysis:preview`. */
export async function prepareAnalysis(db: Database, snapshotId: string) {
  const [snap] = await db
    .select({ commitSha: snapshots.commitSha, analysis: snapshots.analysis, owner: repositories.owner, name: repositories.name, description: repositories.description, license: repositories.licenseSpdx })
    .from(snapshots)
    .innerJoin(repositories, eq(repositories.id, snapshots.repositoryId))
    .where(eq(snapshots.id, snapshotId));
  if (!snap) return null;

  const fileRows = await db
    .select({ id: files.id, path: files.path, language: files.language, lineCount: files.lineCount, kind: files.kind })
    .from(files)
    .where(eq(files.snapshotId, snapshotId));
  const idToPath = new Map(fileRows.map((f) => [f.id, f.path]));
  const pathToId = new Map(fileRows.map((f) => [f.path, f.id]));
  const code = fileRows.filter((f) => isCodeLanguage(f.language));

  // ---- deterministic: imports and type-only flags
  const depRows = await db
    .select({ id: fileDependencies.id, s: fileDependencies.sourceFileId, t: fileDependencies.targetFileId, kind: fileDependencies.kind, line: fileDependencies.importLine, typeOnly: fileDependencies.typeOnly })
    .from(fileDependencies)
    .where(eq(fileDependencies.snapshotId, snapshotId));
  const needText = [...new Set(depRows.filter((d) => d.kind === "reexport" || d.kind === "python").map((d) => d.s))];
  const texts = new Map<string, string>();
  for (let i = 0; i < needText.length; i += 500) {
    const rows = await db
      .select({ id: files.id, content: files.content })
      .from(files)
      .where(and(eq(files.snapshotId, snapshotId), inArray(files.id, needText.slice(i, i + 500))));
    for (const r of rows) texts.set(r.id, r.content);
  }
  const pyTypeLines = new Map<string, Set<number>>();
  const typeOnly = new Map<string, boolean>();
  for (const d of depRows) {
    const text = texts.get(d.s);
    if (d.kind === "python" && text && !pyTypeLines.has(d.s)) pyTypeLines.set(d.s, text.includes("TYPE_CHECKING") ? pythonTypeCheckingLines(text) : new Set());
    const lineText = d.kind === "reexport" ? text?.split("\n")[d.line - 1] : undefined;
    typeOnly.set(d.id, isTypeOnlyImport(d.kind, lineText, pyTypeLines.get(d.s), d.line));
  }
  const edgesByPath = depRows.flatMap((d): [string, string][] => {
    const s = idToPath.get(d.s);
    const t = idToPath.get(d.t);
    return s && t ? [[s, t]] : [];
  });

  // ---- deterministic: modules and facts
  const drafts: Draft[] = groupByFolders(code.map((f) => f.path), edgesByPath);
  const manifestNames = /^(package\.json|pyproject\.toml|setup\.cfg|requirements[^/]*\.txt|jsr\.json|deno\.jsonc?|tsconfig\.json|readme(\.[a-z]+)?|licen[cs]e(\.(md|txt|rst))?|copying)$/i;
  const loaded = await db
    .select({ path: files.path, content: files.content })
    .from(files)
    .where(and(eq(files.snapshotId, snapshotId), sql`${files.path} !~ '/'`));
  const rootText = new Map(loaded.filter((f) => manifestNames.test(f.path)).map((f) => [f.path, f.content]));
  const facts = repoFacts(fileRows.map((f) => ({ path: f.path, content: rootText.get(f.path) ?? null, language: f.language, lineCount: f.lineCount, code: isCodeLanguage(f.language) && f.kind !== "test" })));
  const readmePath = [...rootText.keys()].find((p) => /^readme(\.(md|rst|txt|markdown))?$/i.test(p)) ?? null;

  const moduleOfPath = new Map(drafts.flatMap((d) => d.files.map((f) => [f, d.slug] as const)));
  const graph = moduleGraph(
    depRows.flatMap((d) => {
      const s = idToPath.get(d.s);
      const t = idToPath.get(d.t);
      return s && t ? [{ source: s, target: t, typeOnly: typeOnly.get(d.id) ?? false }] : [];
    }),
    moduleOfPath,
  );
  const symbols = await topSymbols(db, snapshotId);
  const packageNames = new Set([snap.name.toLowerCase(), ...facts.technologies.filter((t) => t.category !== "language" && t.category !== "runtime").map((t) => t.name.toLowerCase())]);
  const promptInput: AnalysisPromptInput = {
    owner: snap.owner,
    name: snap.name,
    description: snap.description,
    license: snap.license ?? facts.license?.spdx ?? null,
    commitSha: snap.commitSha,
    readme: readmePath ? { path: readmePath, text: rootText.get(readmePath) ?? "" } : null,
    facts,
    modules: drafts.map((d) => ({ slug: d.slug, kind: d.kind, folder: d.pathPatterns.join(", "), files: d.files, symbols: d.files.flatMap((f) => symbols.get(f) ?? []) })),
    edges: graph.edges,
  };
  const validation: AnalysisContext = { paths: new Set(fileRows.map((f) => f.path)), modules: drafts.map((d) => ({ slug: d.slug, kind: d.kind, files: d.files })), packageNames };
  return { snap, facts, drafts, graph, depRows, typeOnly, pathToId, promptInput, validation };
}

export async function analyzeSnapshot(deps: AnalyzeDeps, ctx: StageContext): Promise<void> {
  const { db } = deps;
  const snapshotId = ctx.lease.snapshotId;
  const prep = await prepareAnalysis(db, snapshotId);
  if (!prep) return;
  const { snap, facts, depRows, typeOnly, pathToId } = prep;
  let drafts = prep.drafts;

  // ---- LLM
  let run: AnalysisRun | null = null;
  let moves: ReturnType<typeof applyMoves> = { applied: [], rejected: [] };
  if (deps.analysisRouter) {
    run = await withHeartbeat(ctx, deps.heartbeatMs ?? ANALYSIS_HEARTBEAT_MS, (signal) => runRepoAnalysis(deps.analysisRouter!, prep.promptInput, prep.validation, { requestId: `analysis-${ctx.lease.jobId}`, snapshotId, signal }));
    if (run.value) {
      drafts = drafts.map((d) => ({ ...d, files: [...d.files] }));
      moves = applyMoves(drafts, run.value.moves);
    }
  }

  const previous = snap.analysis as RepoAnalysis | null;
  const now = new Date().toISOString();
  const llmOk = !!run?.value;
  // A failed LLM run keeps an earlier good analysis (modules, names, summary) as it is.
  if (deps.analysisRouter && !llmOk && previous?.llm) {
    const kept: RepoAnalysis = { ...previous, calls: run?.calls ?? [], attempt: { at: now, outcome: "kept_previous", error: run?.error ?? null } };
    await withLease(db, ctx.lease, async (tx) => {
      await writeTypeOnly(tx as unknown as Database, depRows, typeOnly);
      await tx.update(snapshots).set({ analysis: kept }).where(eq(snapshots.id, snapshotId));
    });
    deps.log.warn("analysis LLM failed; previous analysis kept", { snapshotId, error: run?.error ?? null });
    await ctx.progress(100, { done: drafts.length, total: drafts.length, unit: "modules" });
    return;
  }

  const v = run?.value ?? null;
  const analysis: RepoAnalysis = {
    version: ANALYSIS_VERSION,
    facts,
    llm: v
      ? {
          model: run!.model ?? "unknown",
          prompt: ANALYZE_PROMPT_VERSION,
          purpose: v.purpose,
          highlights: v.highlights,
          readingOrder: v.readingOrder,
          movesApplied: moves.applied,
          dropped: [...run!.dropped, ...moves.rejected],
        }
      : null,
    calls: run?.calls ?? [],
    attempt: { at: now, outcome: !deps.analysisRouter ? "no_llm" : v ? "llm" : "fallback", error: run?.error ?? null },
  };

  await withLease(db, ctx.lease, async (tx) => {
    await writeTypeOnly(tx as unknown as Database, depRows, typeOnly);
    await tx.delete(modules).where(eq(modules.snapshotId, snapshotId));
    for (const m of drafts) {
      if (!m.files.length) continue;
      const named = v?.names.get(m.slug);
      const [row] = await tx
        .insert(modules)
        .values({
          snapshotId,
          slug: m.slug,
          name: named?.name ?? m.name,
          description: named?.description ?? null,
          pathPatterns: m.pathPatterns,
          origin: moves.applied.some((x) => x.to === m.slug || x.from === m.slug) ? "llm_adjusted" : "folder",
          kind: m.kind,
        })
        .returning({ id: modules.id });
      const ids = m.files.map((p) => pathToId.get(p)).filter((x): x is string => !!x);
      for (let i = 0; i < ids.length; i += 1_000) await tx.insert(moduleFiles).values(ids.slice(i, i + 1_000).map((fileId) => ({ moduleId: row!.id, fileId })));
    }
    await tx
      .update(snapshots)
      .set({
        summary: v ? { tr: v.purpose.tr, en: v.purpose.en } : null,
        summaryModel: v ? (run!.model ?? null) : null,
        analysis,
        analysisVersion: ANALYSIS_VERSION,
        stats: sql`${snapshots.stats} || ${JSON.stringify({ modules: drafts.length, moduleSizes: Object.fromEntries(drafts.map((m) => [m.slug, m.files.length])) })}::jsonb`,
      })
      .where(eq(snapshots.id, snapshotId));
  });
  await ctx.progress(100, { done: drafts.length, total: drafts.length, unit: "modules" });
}

/**
 * Recomputes only the deterministic facts (technologies, entry points,
 * languages, license) and type-only flags of an analysed snapshot: no LLM
 * call, modules and the LLM summary stay. `pnpm analysis:facts <snapshotId>`.
 */
export async function refreshFacts(db: Database, snapshotId: string): Promise<RepoAnalysis["facts"] | null> {
  const prep = await prepareAnalysis(db, snapshotId);
  if (!prep) return null;
  await db.transaction(async (tx) => {
    await writeTypeOnly(tx as unknown as Database, prep.depRows, prep.typeOnly);
    await tx
      .update(snapshots)
      .set({ analysis: sql`jsonb_set(coalesce(${snapshots.analysis}, '{}'::jsonb), '{facts}', ${JSON.stringify(prep.facts)}::jsonb)` })
      .where(eq(snapshots.id, snapshotId));
  });
  return prep.facts;
}

async function writeTypeOnly(db: Database, rows: { id: string; typeOnly: boolean }[], next: Map<string, boolean>) {
  const on = rows.filter((r) => next.get(r.id) && !r.typeOnly).map((r) => r.id);
  const off = rows.filter((r) => !next.get(r.id) && r.typeOnly).map((r) => r.id);
  for (let i = 0; i < on.length; i += 1_000) await db.update(fileDependencies).set({ typeOnly: true }).where(inArray(fileDependencies.id, on.slice(i, i + 1_000)));
  for (let i = 0; i < off.length; i += 1_000) await db.update(fileDependencies).set({ typeOnly: false }).where(inArray(fileDependencies.id, off.slice(i, i + 1_000)));
}

/** Top-level functions and classes per file (first chunk of each symbol), for the prompt. */
async function topSymbols(db: Database, snapshotId: string): Promise<Map<string, string[]>> {
  const rows = await db.execute<{ path: string; name: string }>(sql`
    SELECT DISTINCT ON (f.path, c.symbol_name) f.path, c.symbol_name AS name
      FROM ${chunks} c JOIN ${files} f ON f.id = c.file_id
     WHERE c.snapshot_id = ${snapshotId} AND c.symbol_name IS NOT NULL AND c.parent_symbol IS NULL AND c.symbol_kind IN ('function', 'class', 'interface', 'type', 'enum')
     ORDER BY f.path, c.symbol_name, c.start_line`);
  const out = new Map<string, string[]>();
  for (const r of rows) {
    const list = out.get(r.path) ?? [];
    if (list.length < 5) list.push(r.name);
    out.set(r.path, list);
  }
  return out;
}

/**
 * Keeps the job's heartbeat fresh during a long LLM call: every
 * ANALYSIS_HEARTBEAT_MS it reports progress, which also checks the lease. If
 * the lease is lost the call is aborted and the lease error is rethrown.
 */
async function withHeartbeat<T>(ctx: StageContext, everyMs: number, fn: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const local = new AbortController();
  let leaseError: unknown = null;
  let beat = 0;
  const timer = setInterval(() => {
    beat++;
    ctx.progress(Math.min(90, 10 + beat * 5)).catch((error: unknown) => {
      leaseError = error;
      local.abort();
    });
  }, everyMs);
  try {
    const signal = ctx.signal ? AbortSignal.any([ctx.signal, local.signal]) : local.signal;
    return await fn(signal);
  } catch (error) {
    if (leaseError) throw leaseError;
    throw error;
  } finally {
    clearInterval(timer);
    if (leaseError) throw leaseError;
  }
}
