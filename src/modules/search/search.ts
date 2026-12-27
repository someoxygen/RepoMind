import { sql } from "drizzle-orm";
import type { Database } from "@/infrastructure/db";
import { estimateTokens } from "@/infrastructure/embeddings";
import { type FileKind, splitIdentifier } from "@/modules/indexing";
import { type QueryIntent, type QueryLang, buildTsQuery, detectQueryIntent, detectQueryLang, queryTerms } from "./query";

/**
 * Hybrid retrieval over one snapshot (plan §9, Stage 3A). Every query is
 * filtered by snapshot_id; nothing here reads another snapshot's rows.
 *
 *  1. candidates: exact vector scan (ADR-0005), FTS with OR + ts_rank_cd,
 *     symbol-name matches and file-name matches;
 *  2. RRF (k=60) over the per-list file ranks; RRF is for ORDER only;
 *  3. translations of one docs page collapse into one result (query
 *     language, else the base/English page);
 *  4. optional kind priority: code questions prefer source files, docs
 *     questions prefer docs, nothing is removed;
 *  5. context (Stage 3B): a tiered token budget, so low-relevance extra
 *     chunks never displace the top files or their import neighbours.
 */

export const SEARCH_MODES = ["vector", "text", "hybrid", "hybrid_priority"] as const;
export type SearchMode = (typeof SEARCH_MODES)[number];
export type ListName = "vector" | "fts" | "symbol" | "name";

export type KindWeights = Record<FileKind, number>;

export interface SearchTuning {
  rrfK: number;
  /** Candidates taken from each chunk list. */
  candidates: number;
  /** Multiplier per list in RRF. */
  listWeights: Record<ListName, number>;
  /** ts_rank_cd normalization flags (0 = none, 1 = divide by 1 + log(length)). */
  rankNormalization: number;
  /**
   * Terms found in more than this share of the snapshot's chunks are left out
   * of the FTS query (corpus stop words such as the project's own name);
   * ts_rank_cd has no IDF, so they would decide the order. 1 = keep all.
   */
  maxTermDf: number;
  /** Kind priority per intent (hybrid_priority only). */
  priority: Record<QueryIntent, KindWeights>;
}

/**
 * Tuned on the dev split only (evals/search, docs/stage-3a/README.md): a
 * 72-point grid; many settings reach the same dev recall, so the middle of
 * that plateau was taken (vector x2, terms in <= 30 % of chunks, no length
 * normalization, medium kind weights) rather than the single best run.
 */
export const DEFAULT_TUNING: SearchTuning = {
  rrfK: 60,
  candidates: 100,
  listWeights: { vector: 2, fts: 1, symbol: 1, name: 1 },
  rankNormalization: 0,
  maxTermDf: 0.3,
  priority: {
    code: { source: 1, test: 0.6, docs: 0.7, config: 0.5 },
    docs: { docs: 1, source: 0.9, test: 0.6, config: 0.5 },
  },
};

export interface ContextOptions {
  maxPerFile: number;
  /** Files whose hits are considered, in rank order. */
  maxFiles: number;
  /** Import neighbours added after the hits (one chunk each). */
  neighbors: number;
  /** Neighbours are taken from the top N files. */
  neighborsFromTop: number;
  budgetTokens: number;
  /**
   * "tiered" (Stage 3B): first chunks of the top files, then import
   * neighbours, then first chunks of the other files, then extra chunks by
   * relevance. "rank" (Stage 3A): every chunk of file 1, then file 2, ...
   */
  allocation: "tiered" | "rank";
  /** Extra chunks below this share of the best fused chunk score are dropped (tiered only). */
  minExtraRelevance: number;
  /**
   * Code questions: at most this many docs files in the context, one chunk
   * each, so documentation supports the answer instead of replacing the
   * code (Stage 3B review). Their slots go to the next ranked files.
   * Docs questions are not limited. Infinity = off.
   */
  maxDocsFilesForCode: number;
  /**
   * Code questions: fill the top source files (neighborsFromTop) up to
   * maxPerFile by cosine order before the extras, so a long file's core
   * (e.g. mergeConfig.js's merge map) is not left out (Stage 3B review).
   */
  fillTopSource: boolean;
  /** Longest chunk a neighbour may contribute (default NEIGHBOR_MAX_TOKENS). */
  neighborMaxTokens?: number;
}

/**
 * Plan §9 limits. Stage 3B (docs/stage-3b/README.md) also tried reserving
 * context for the top 3 vector files: no gain on dev, worse at small
 * budgets, so it was removed.
 */
export const DEFAULT_CONTEXT: ContextOptions = { maxPerFile: 3, maxFiles: 8, neighbors: 4, neighborsFromTop: 3, budgetTokens: 10_000, allocation: "tiered", minExtraRelevance: 0.25, maxDocsFilesForCode: 2, fillTopSource: true };
/** The context as reviewed at the end of Stage 3B (for eval comparisons). */
export const LEGACY_3B_CONTEXT: Partial<ContextOptions> = { maxDocsFilesForCode: Infinity, fillTopSource: false, neighborMaxTokens: Infinity };

export interface SearchInput {
  text: string;
  /** Query embedding; required for vector and hybrid modes. */
  vector: number[] | null;
  lang?: QueryLang;
  intent?: QueryIntent;
  /** Extra search terms (query expansion, Stage 3B); only the text lists use them. */
  extraTerms?: string[];
}

export interface SearchOptions {
  mode?: SearchMode;
  limit?: number;
  /** Collapse translations of one docs page (default true). */
  dedupe?: boolean;
  tuning?: SearchTuning;
  /** null skips context selection (retrieval-only evaluation). */
  context?: ContextOptions | null;
}

export interface RankedFile {
  fileId: string;
  path: string;
  kind: FileKind | null;
  score: number;
  /** 1-based rank in each list that found the file. */
  ranks: Partial<Record<ListName, number>>;
  /** Other translations of the same page that were folded into this result. */
  translations: string[];
}

export interface ContextChunk {
  chunkId: string;
  fileId: string;
  path: string;
  startLine: number;
  endLine: number;
  symbol: string | null;
  content: string;
  tokens: number;
  reason: "hit" | "neighbor";
  /** Rank of the file (hits) or of the file it is imported by / imports (neighbours). */
  fileRank: number;
}

export interface SearchResult {
  lang: QueryLang;
  intent: QueryIntent;
  mode: SearchMode;
  files: RankedFile[];
  context: ContextChunk[];
  contextTokens: number;
  /** Plan §9.2 signals (logged only; the evidence gate is off). */
  signals: { maxCosine: number | null; symbolHit: boolean; maxTextRank: number | null };
  timings: Record<string, number>;
}

interface ChunkHit {
  chunkId: string;
  fileId: string;
  score: number;
}

interface FileRow {
  id: string;
  path: string;
  kind: FileKind | null;
  docGroup: string | null;
  docLang: string | null;
}

const vectorLiteral = (v: readonly number[]) => `[${v.join(",")}]`;

export async function searchSnapshot(db: Database, snapshotId: string, input: SearchInput, opts: SearchOptions = {}): Promise<SearchResult> {
  const mode = opts.mode ?? "hybrid_priority";
  const tuning = opts.tuning ?? DEFAULT_TUNING;
  const limit = opts.limit ?? 10;
  const lang = input.lang ?? detectQueryLang(input.text);
  const intent = input.intent ?? detectQueryIntent(input.text);
  const useVector = mode !== "text";
  const useText = mode !== "vector";
  if (useVector && !input.vector) throw new Error(`mode ${mode} needs a query vector`);
  const timings: Record<string, number> = {};
  const time = async <T>(name: string, fn: () => Promise<T>): Promise<T> => {
    const t0 = performance.now();
    try {
      return await fn();
    } finally {
      timings[name] = Math.round((performance.now() - t0) * 10) / 10;
    }
  };
  const started = performance.now();

  const terms = queryTerms(input.extraTerms?.length ? `${input.text} ${input.extraTerms.join(" ")}` : input.text);
  const tsq = useText ? await time("terms", () => specificTerms(db, snapshotId, terms.words, tuning.maxTermDf)) : null;

  const [fileRows, vectorHits, ftsHits, symbolHits] = await Promise.all([
    time("files", () => loadFiles(db, snapshotId)),
    useVector ? time("vector", () => vectorList(db, snapshotId, input.vector!, tuning.candidates)) : Promise.resolve([] as ChunkHit[]),
    useText && tsq ? time("fts", () => ftsList(db, snapshotId, tsq, tuning)) : Promise.resolve([] as ChunkHit[]),
    useText && terms.names.length ? time("symbol", () => symbolList(db, snapshotId, terms.names, tsq)) : Promise.resolve([] as ChunkHit[]),
  ]);
  const byId = new Map(fileRows.map((f) => [f.id, f]));
  const nameHits = useText ? fileNameList(fileRows, terms.words, terms.names) : [];

  // RRF over file ranks; each list ranks a file by its best chunk.
  const lists: [ListName, string[]][] = [
    ["vector", uniqueFiles(vectorHits)],
    ["fts", uniqueFiles(ftsHits)],
    ["symbol", uniqueFiles(symbolHits)],
    ["name", nameHits],
  ];
  const fused = new Map<string, { score: number; ranks: Partial<Record<ListName, number>> }>();
  for (const [name, ids] of lists) {
    ids.forEach((id, i) => {
      const e = fused.get(id) ?? { score: 0, ranks: {} };
      e.score += tuning.listWeights[name] / (tuning.rrfK + i + 1);
      e.ranks[name] = i + 1;
      fused.set(id, e);
    });
  }

  let ranked: RankedFile[] = [...fused.entries()]
    .map(([fileId, e]) => {
      const f = byId.get(fileId)!;
      return { fileId, path: f.path, kind: f.kind, score: e.score, ranks: e.ranks, translations: [] as string[] };
    })
    .sort(byScore);
  if (opts.dedupe ?? true) ranked = collapseTranslations(ranked, byId, lang);
  if (mode === "hybrid_priority") {
    const w = tuning.priority[intent];
    ranked = ranked.map((r) => ({ ...r, score: r.score * (r.kind ? w[r.kind] : 1) })).sort(byScore);
  }

  let context: ContextChunk[] = [];
  if (opts.context !== null) {
    const chunkScore = fuseChunks([vectorHits, ftsHits, symbolHits], tuning.rrfK);
    context = await time("context", () => selectContext(db, snapshotId, ranked, chunkScore, input.vector, opts.context ?? DEFAULT_CONTEXT, intent));
  }
  timings.total = Math.round((performance.now() - started) * 10) / 10;

  return {
    lang,
    intent,
    mode,
    files: ranked.slice(0, limit),
    context,
    contextTokens: context.reduce((n, c) => n + c.tokens, 0),
    signals: {
      maxCosine: vectorHits[0]?.score ?? null,
      symbolHit: symbolHits.length > 0,
      maxTextRank: ftsHits[0]?.score ?? null,
    },
    timings,
  };
}

function byScore(a: { score: number; path: string }, b: { score: number; path: string }): number {
  return b.score - a.score || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
}

function uniqueFiles(hits: readonly ChunkHit[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const h of hits) {
    if (seen.has(h.fileId)) continue;
    seen.add(h.fileId);
    out.push(h.fileId);
  }
  return out;
}

/** Chunk-level RRF across the chunk lists; picks which chunks of a file go into the context. */
function fuseChunks(lists: readonly (readonly ChunkHit[])[], k: number): Map<string, { fileId: string; score: number }> {
  const out = new Map<string, { fileId: string; score: number }>();
  for (const list of lists)
    list.forEach((h, i) => {
      const e = out.get(h.chunkId) ?? { fileId: h.fileId, score: 0 };
      e.score += 1 / (k + i + 1);
      out.set(h.chunkId, e);
    });
  return out;
}

// ------------------------------------------------------------------ lists

/**
 * Builds the OR tsquery from the terms that are specific enough in this
 * snapshot (document frequency <= maxTermDf). If every term is common, the
 * rarest one is kept so that a query never loses all its text terms.
 */
async function specificTerms(db: Database, snapshotId: string, words: readonly string[], maxTermDf: number): Promise<string | null> {
  const parts = buildTsQuery(words)?.split(" | ") ?? [];
  if (parts.length === 0) return null;
  if (maxTermDf >= 1) return parts.join(" | ");
  const rows = await db.execute<{ term: string; df: number; total: number }>(sql`
    WITH n AS (SELECT count(*)::int AS total FROM chunks WHERE snapshot_id = ${snapshotId})
    SELECT t.term, n.total,
           (SELECT count(*)::int FROM chunks c WHERE c.snapshot_id = ${snapshotId} AND c.search_tsv @@ to_tsquery('simple', t.term)) AS df
      FROM unnest(${`{${parts.map((p) => `"${p}"`).join(",")}}`}::text[]) AS t(term), n`);
  const kept = rows.filter((r) => r.df > 0 && r.df <= maxTermDf * r.total).map((r) => r.term);
  if (kept.length) return kept.join(" | ");
  const rarest = rows.filter((r) => r.df > 0).sort((a, b) => a.df - b.df)[0];
  return rarest ? rarest.term : null;
}

async function loadFiles(db: Database, snapshotId: string): Promise<FileRow[]> {
  const rows = await db.execute<{ id: string; path: string; kind: FileKind | null; doc_group: string | null; doc_lang: string | null }>(sql`
    SELECT id, path, kind, doc_group, doc_lang FROM files WHERE snapshot_id = ${snapshotId}`);
  return rows.map((r) => ({ id: r.id, path: r.path, kind: r.kind, docGroup: r.doc_group, docLang: r.doc_lang }));
}

/** Exact cosine scan (no ANN index, ADR-0005); ~7K chunks per snapshot at most. */
async function vectorList(db: Database, snapshotId: string, vector: readonly number[], limit: number): Promise<ChunkHit[]> {
  const v = vectorLiteral(vector);
  const rows = await db.execute<{ id: string; file_id: string; score: number }>(sql`
    SELECT id, file_id, 1 - (embedding <=> ${v}::vector) AS score
      FROM chunks
     WHERE snapshot_id = ${snapshotId} AND embedding IS NOT NULL
     ORDER BY embedding <=> ${v}::vector, id
     LIMIT ${limit}`);
  return rows.map((r) => ({ chunkId: r.id, fileId: r.file_id, score: Number(r.score) }));
}

async function ftsList(db: Database, snapshotId: string, tsq: string, tuning: SearchTuning): Promise<ChunkHit[]> {
  const rows = await db.execute<{ id: string; file_id: string; score: number }>(sql`
    SELECT id, file_id, ts_rank_cd(search_tsv, q, ${tuning.rankNormalization}::int) AS score
      FROM chunks, to_tsquery('simple', ${tsq}) AS q
     WHERE snapshot_id = ${snapshotId} AND search_tsv @@ q
     ORDER BY score DESC, id
     LIMIT ${tuning.candidates}`);
  return rows.map((r) => ({ chunkId: r.id, fileId: r.file_id, score: Number(r.score) }));
}

/** Chunks whose symbol (or parent symbol) is one of the query's names, e.g. "next", "bodylimit". */
async function symbolList(db: Database, snapshotId: string, names: readonly string[], tsq: string | null): Promise<ChunkHit[]> {
  const arr = `{${names.map((n) => `"${n.replace(/["\\]/g, "")}"`).join(",")}}`;
  const rank = tsq ? sql`ts_rank_cd(search_tsv, to_tsquery('simple', ${tsq}), 1)` : sql`0`;
  const rows = await db.execute<{ id: string; file_id: string; exact: number; score: number }>(sql`
    SELECT id, file_id,
           CASE WHEN lower(symbol_name) = ANY(${arr}::text[]) THEN 0 ELSE 1 END AS exact,
           ${rank} AS score
      FROM chunks
     WHERE snapshot_id = ${snapshotId}
       AND (lower(symbol_name) = ANY(${arr}::text[]) OR lower(parent_symbol) = ANY(${arr}::text[]))
     ORDER BY exact, score DESC, id
     LIMIT 50`);
  return rows.map((r) => ({ chunkId: r.id, fileId: r.file_id, score: Number(r.score) }));
}

const GENERIC_BASENAMES = new Set(["index", "__init__", "main", "mod", "utils", "types", "constants", "helpers"]);

/**
 * Files whose name matches query words: "retry" -> retry.py, retry.md;
 * "cors" -> middleware/cors/index.ts (generic names use the folder name).
 * Score is the share of the name's parts that the query covers.
 */
function fileNameList(rows: readonly FileRow[], words: readonly string[], names: readonly string[]): string[] {
  const wordSet = new Set(words);
  const nameSet = new Set(names);
  const covers = (part: string) =>
    wordSet.has(part) || [...wordSet].some((w) => w.length >= 4 && part.length >= 4 && (part.startsWith(w) || w.startsWith(part)));
  const scored: { id: string; path: string; score: number }[] = [];
  for (const f of rows) {
    const segs = f.path.split("/");
    let base = segs[segs.length - 1]!.replace(/\.[^.]+$/, "").replace(/\.(test|spec|d)$/, "");
    if (GENERIC_BASENAMES.has(base.toLowerCase()) && segs.length > 1) base = segs[segs.length - 2]!;
    const joined = base.toLowerCase().replace(/[^a-z0-9]/g, "");
    const parts = splitIdentifier(base);
    let score = 0;
    if (nameSet.has(joined)) score = 1;
    else if (parts.length) score = parts.filter(covers).length / parts.length;
    if (score >= 0.5) scored.push({ id: f.id, path: f.path, score });
  }
  return scored
    .sort((a, b) => b.score - a.score || a.path.length - b.path.length || (a.path < b.path ? -1 : 1))
    .slice(0, 30)
    .map((s) => s.id);
}

// ----------------------------------------------------------- translations

/**
 * Keeps one page per docs translation group. The group takes its best score;
 * the page shown is the one in the query language, else the base page
 * (no language marker or "en"), else the best-scoring one.
 */
function collapseTranslations(ranked: RankedFile[], byId: Map<string, FileRow>, lang: QueryLang): RankedFile[] {
  const groups = new Map<string, RankedFile[]>();
  for (const r of ranked) {
    const f = byId.get(r.fileId)!;
    const key = f.docGroup ? `g:${f.docGroup}` : `f:${r.fileId}`;
    (groups.get(key) ?? groups.set(key, []).get(key)!).push(r);
  }
  const pref = (r: RankedFile) => {
    const l = byId.get(r.fileId)!.docLang;
    if (l === lang || l?.startsWith(`${lang}-`)) return 0;
    if (l === null || l === "en" || l.startsWith("en-")) return 1;
    return 2;
  };
  const out: RankedFile[] = [];
  for (const members of groups.values()) {
    const best = members[0]!; // ranked is sorted, so the first member scores highest
    const shown = [...members].sort((a, b) => pref(a) - pref(b) || b.score - a.score)[0]!;
    const ranks: Partial<Record<ListName, number>> = {};
    for (const m of members) for (const [k, v] of Object.entries(m.ranks) as [ListName, number][]) ranks[k] = Math.min(ranks[k] ?? Infinity, v);
    out.push({ ...shown, score: best.score, ranks, translations: members.filter((m) => m !== shown).map((m) => m.path) });
  }
  return out.sort(byScore);
}

// ---------------------------------------------------------------- context

type ChunkRow = {
  id: string;
  file_id: string;
  start_line: number;
  end_line: number;
  symbol_name: string | null;
  content: string;
  cos: number | null;
};

/**
 * Picks the chunks sent to the model, inside a token budget.
 *
 * "tiered" (default since Stage 3B) fills the budget in priority order:
 *   1. the best chunk of each of the top `neighborsFromTop` files;
 *   2. the best chunk of each import neighbour of those files;
 *   3. the best chunk of the remaining top files;
 *   4. extra chunks (up to `maxPerFile` per file) by fused chunk relevance,
 *      skipping chunks below `minExtraRelevance` of the best score.
 * So a long, weakly related file can no longer use the budget that the
 * top files' neighbours needed. The output is ordered by file rank, then
 * line, so the prompt reads file by file.
 */
async function selectContext(
  db: Database,
  snapshotId: string,
  ranked: readonly RankedFile[],
  chunkScore: Map<string, { fileId: string; score: number }>,
  vector: number[] | null,
  opts: ContextOptions,
  intent: QueryIntent = "code",
): Promise<ContextChunk[]> {
  const limitDocs = intent === "code" && opts.allocation === "tiered";
  const docsOnly = new Set<string>();
  const top: RankedFile[] = [];
  for (const r of ranked) {
    if (top.length >= opts.maxFiles) break;
    if (limitDocs && r.kind === "docs") {
      if (docsOnly.size >= opts.maxDocsFilesForCode) continue;
      docsOnly.add(r.fileId);
    }
    top.push(r);
  }
  const neighborRows = top.length && opts.neighbors > 0 ? await importNeighbors(db, snapshotId, top.slice(0, opts.neighborsFromTop).map((r) => r.fileId)) : [];
  const selected = new Set(top.map((r) => r.fileId));
  const neighbors: { fileId: string; path: string; fromRank: number }[] = [];
  for (const n of neighborRows) {
    if (neighbors.length >= opts.neighbors) break;
    if (selected.has(n.fileId) || neighbors.some((x) => x.fileId === n.fileId)) continue;
    neighbors.push({ fileId: n.fileId, path: n.path, fromRank: top.findIndex((r) => r.fileId === n.fromFileId) + 1 });
  }
  const fileIds = [...selected, ...neighbors.map((n) => n.fileId)];
  if (fileIds.length === 0) return [];

  const cos = vector ? sql`1 - (embedding <=> ${vectorLiteral(vector)}::vector)` : sql`NULL::float8`;
  const rows = await db.execute<ChunkRow>(sql`
    SELECT id, file_id, start_line, end_line, symbol_name, content, ${cos} AS cos
      FROM chunks
     WHERE snapshot_id = ${snapshotId} AND file_id = ANY(${`{${fileIds.join(",")}}`}::uuid[])`);
  const perFile = new Map<string, ChunkRow[]>();
  for (const r of rows) (perFile.get(r.file_id) ?? perFile.set(r.file_id, []).get(r.file_id)!).push(r);
  const order = (a: ChunkRow, b: ChunkRow) =>
    (chunkScore.get(b.id)?.score ?? 0) - (chunkScore.get(a.id)?.score ?? 0) || (Number(b.cos ?? 0) - Number(a.cos ?? 0)) || a.start_line - b.start_line;
  for (const list of perFile.values()) list.sort(order);

  const out: ContextChunk[] = [];
  const taken = new Set<string>();
  const countPerFile = new Map<string, number>();
  let used = 0;
  const take = (c: ChunkRow, path: string, reason: ContextChunk["reason"], fileRank: number) => {
    if (taken.has(c.id)) return true;
    const tokens = estimateTokens([c.content]);
    if (used + tokens > opts.budgetTokens) return false;
    used += tokens;
    taken.add(c.id);
    countPerFile.set(c.file_id, (countPerFile.get(c.file_id) ?? 0) + 1);
    out.push({ chunkId: c.id, fileId: c.file_id, path, startLine: c.start_line, endLine: c.end_line, symbol: c.symbol_name, content: c.content, tokens, reason, fileRank });
    return true;
  };
  /** Best chunk that fits; a file whose best chunk is too large tries its next one. */
  const takeFirst = (fileId: string, path: string, reason: ContextChunk["reason"], rank: number, maxTokens = Infinity) => {
    for (const c of perFile.get(fileId) ?? []) if (estimateTokens([c.content]) <= maxTokens && take(c, path, reason, rank)) return;
  };

  if (opts.allocation === "rank") {
    top.forEach((r, i) => {
      let n = 0;
      for (const c of perFile.get(r.fileId) ?? []) {
        if (n >= opts.maxPerFile) break;
        if (take(c, r.path, "hit", i + 1)) n++;
      }
    });
    for (const nb of neighbors) takeFirst(nb.fileId, nb.path, "neighbor", nb.fromRank);
    return out;
  }

  const head = opts.neighborsFromTop;
  top.slice(0, head).forEach((r, i) => takeFirst(r.fileId, r.path, "hit", i + 1));
  for (const nb of neighbors) takeFirst(nb.fileId, nb.path, "neighbor", nb.fromRank, opts.neighborMaxTokens ?? NEIGHBOR_MAX_TOKENS);
  top.slice(head).forEach((r, i) => takeFirst(r.fileId, r.path, "hit", head + i + 1));

  // Code questions: the top source files may be long, and their other chunks often never
  // reached a candidate list (no fused score). Fill them first, up to maxPerFile, by cosine.
  if (limitDocs && opts.fillTopSource) {
    top.slice(0, head).forEach((r, i) => {
      if (r.kind !== "source") return;
      for (const c of perFile.get(r.fileId) ?? []) {
        if ((countPerFile.get(r.fileId) ?? 0) >= opts.maxPerFile) break;
        take(c, r.path, "hit", i + 1);
      }
    });
  }

  // Extra chunks of the top files, most relevant first, across files.
  const rankOf = new Map<string, { path: string; rank: number; reason: ContextChunk["reason"] }>();
  top.forEach((r, i) => rankOf.set(r.fileId, { path: r.path, rank: i + 1, reason: "hit" }));
  const best = Math.max(0, ...[...chunkScore.values()].map((c) => c.score));
  const extras = [...rankOf.keys()]
    .filter((id) => !docsOnly.has(id))
    .flatMap((id) => (perFile.get(id) ?? []).slice(1).map((c) => ({ c, score: chunkScore.get(c.id)?.score ?? 0 })))
    .filter((x) => best > 0 && x.score >= best * opts.minExtraRelevance)
    .sort((a, b) => b.score - a.score || rankOf.get(a.c.file_id)!.rank - rankOf.get(b.c.file_id)!.rank || a.c.start_line - b.c.start_line);
  for (const { c } of extras) {
    if ((countPerFile.get(c.file_id) ?? 0) >= opts.maxPerFile) continue;
    const meta = rankOf.get(c.file_id)!;
    take(c, meta.path, meta.reason, meta.rank);
  }
  const fileOrder = new Map<string, number>();
  out.forEach((c) => fileOrder.set(c.fileId, Math.min(fileOrder.get(c.fileId) ?? Infinity, c.reason === "neighbor" ? 1000 + c.fileRank : c.fileRank)));
  return out.sort((a, b) => fileOrder.get(a.fileId)! - fileOrder.get(b.fileId)! || (a.fileId < b.fileId ? -1 : a.fileId > b.fileId ? 1 : 0) || a.startLine - b.startLine);
}

/** A neighbour is a hint, not the answer: a long class body (e.g. 1,500 tokens) must not take the budget. */
const NEIGHBOR_MAX_TOKENS = 800;

/** Files imported by, or importing, the given files (same snapshot only): nearest rank first, source before tests/config, most edges first. */
async function importNeighbors(db: Database, snapshotId: string, fileIds: readonly string[]): Promise<{ fileId: string; path: string; fromFileId: string }[]> {
  const ids = `{${fileIds.join(",")}}`;
  const rows = await db.execute<{ file_id: string; path: string; kind: FileKind | null; from_id: string; edges: number }>(sql`
    SELECT n.file_id, f.path, f.kind, n.from_id, count(*)::int AS edges
      FROM (
        SELECT target_file_id AS file_id, source_file_id AS from_id FROM file_dependencies
         WHERE snapshot_id = ${snapshotId} AND source_file_id = ANY(${ids}::uuid[])
        UNION ALL
        SELECT source_file_id, target_file_id FROM file_dependencies
         WHERE snapshot_id = ${snapshotId} AND target_file_id = ANY(${ids}::uuid[])
      ) n
      JOIN files f ON f.id = n.file_id AND f.snapshot_id = ${snapshotId}
     GROUP BY n.file_id, f.path, f.kind, n.from_id`);
  const rank = new Map(fileIds.map((id, i) => [id, i]));
  return rows
    .map((r) => ({ fileId: r.file_id, path: r.path, fromFileId: r.from_id, edges: r.edges, kindPenalty: r.kind === "source" ? 0 : 1 }))
    .sort((a, b) => rank.get(a.fromFileId)! - rank.get(b.fromFileId)! || a.kindPenalty - b.kindPenalty || b.edges - a.edges || (a.path < b.path ? -1 : 1));
}
