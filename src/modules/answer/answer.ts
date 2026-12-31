import { sql } from "drizzle-orm";
import type { AskEvent, AskHistoryItem, Citation } from "@/contracts/ask";
import { githubBlobUrl } from "@/contracts/ask";
import type { Database } from "@/infrastructure/db";
import type { EmbeddingProvider } from "@/infrastructure/embeddings";
import { estimateTokens } from "@/infrastructure/embeddings";
import { type ModelRouter, RouterError } from "@/infrastructure/llm";
import type { Logger } from "@/infrastructure/logger";
import { type ContextChunk, type ContextOptions, DEFAULT_CONTEXT, QueryQuotaError, detectQueryLang, embedQuery, searchSnapshot } from "@/modules/search";
import { CitationParser, stripMarkers } from "./citations";
import { expandQuery } from "./expand";
import { getRepoSummaryForPrompt } from "@/modules/architecture";
import { classifyFile } from "@/modules/indexing";
import { ANSWER_PROMPT_VERSION, type PromptSource, answerSystem, answerUserMessage } from "./prompts/answer.v1";
import { ANSWER_V2_VERSION, type SourceKind, answerSystemV2, answerUserMessageV2 } from "./prompts/answer.v2";
import { ANSWER_V3_VERSION, answerSystemV3, answerUserMessageV3 } from "./prompts/answer.v3";
import { settingDefaults } from "./defaults";
import { CONTROL_CHARS } from "./paths";

export const ANSWER_PROMPTS = [ANSWER_PROMPT_VERSION, ANSWER_V2_VERSION, ANSWER_V3_VERSION] as const;
export type AnswerPromptVersion = (typeof ANSWER_PROMPTS)[number];
/** Default for live answers. */
export const CURRENT_ANSWER_PROMPT: AnswerPromptVersion = ANSWER_V3_VERSION;

/** Plan §9.3: at most 6 turns and 4K tokens of history reach the prompt. */
export const HISTORY_MAX_TURNS = 6;
export const HISTORY_MAX_TOKENS = 4_000;
/** Overview questions: README share of the context budget (the repo summary goes into the layout block). */
const README_BUDGET = 3_000;

export interface AnswerDeps {
  db: Database;
  router: ModelRouter;
  embeddings: EmbeddingProvider;
  neuronsPerDay: number | null;
  expansion: "off" | "tr" | "all";
  context?: Partial<ContextOptions>;
  /** Prompt version (default CURRENT_ANSWER_PROMPT); evals compare versions. */
  prompt?: AnswerPromptVersion;
  log?: Logger;
}

export interface AnswerSnapshot {
  id: string;
  owner: string;
  name: string;
  commitSha: string;
}

export interface AnswerInput {
  snapshot: AnswerSnapshot;
  question: string;
  history: AskHistoryItem[];
  requestId: string;
  signal?: AbortSignal;
  pinnedModel?: string;
  /** See RouteContext.deadlineAt; the ask route sets it from ASK_DEADLINE_MS. */
  deadlineAt?: Date;
}

/** Test and eval hook: what went into the prompt. */
export interface AnswerTrace {
  lang: "tr" | "en";
  searchText: string;
  overview: boolean;
  intent: "code" | "docs" | "overview";
  prompt: AnswerPromptVersion;
  sources: (PromptSource & { kind: SourceKind; defines?: string[] })[];
  dropped: string[];
  system: string;
  user: string;
  /** answer.v3: option/setting names whose assignments were looked up. */
  settingNames: string[];
  /** Extra FTS/symbol/file-name terms (history hints and query expansion). */
  extraTerms: string[];
}

/**
 * Untrusted browser history -> at most 6 turns / 4K tokens, newest kept,
 * citation markers removed (their ids belonged to old sources).
 */
export function capHistory(history: readonly AskHistoryItem[]): { role: "user" | "assistant"; content: string; paths: string[] }[] {
  const items = history.map((h) => ({ role: h.role, content: stripMarkers(h.content).trim().slice(0, 4_000), paths: h.paths ?? [] })).filter((h) => h.content);
  const out: typeof items = [];
  let tokens = 0;
  let turns = 0;
  for (let i = items.length - 1; i >= 0; i--) {
    const t = estimateTokens([items[i]!.content]);
    if (tokens + t > HISTORY_MAX_TOKENS) break;
    if (items[i]!.role === "user" && ++turns > HISTORY_MAX_TURNS) break;
    tokens += t;
    out.unshift(items[i]!);
  }
  // The prompt shows Q/A pairs; a leading answer without its question is noise.
  while (out[0]?.role === "assistant") out.shift();
  return out;
}

const OVERVIEW = [
  /\b(what (does|is) (this|the) (repo(sitory)?|project|library|framework|codebase)|overview|architecture|high[- ]level|main (modules|components|parts)|project structure|how is (the|this) (code|project|repo) (organi[sz]ed|structured))\b/i,
  /(bu (repo|proje|kütüphane|depo)\w* (ne|nedir|ne işe)|genel bakış|mimari|ana (modül|bileşen|parça)|proje yapısı|nasıl (organize|yapılandırılmış)|kod tabanı(nın)? yapısı|ne işe yarıyor)/iu,
];
export function isOverviewQuestion(question: string): boolean {
  return OVERVIEW.some((r) => r.test(question));
}

/** A follow-up ("Peki bu nerede çağrılıyor?") is searched together with the previous question. */
export function searchTextFor(question: string, history: readonly { role: string; content: string }[]): string {
  const lastQ = [...history].reverse().find((h) => h.role === "user")?.content;
  if (!lastQ) return question;
  const words = question.split(/\s+/).filter(Boolean).length;
  return words <= 12 ? `${lastQ.slice(0, 400)}\n${question}` : question;
}

async function readmeChunks(db: Database, snapshotId: string): Promise<ContextChunk[]> {
  const rows = await db.execute<{ id: string; file_id: string; path: string; start_line: number; end_line: number; symbol_name: string | null; content: string }>(sql`
    SELECT c.id, c.file_id, f.path, c.start_line, c.end_line, c.symbol_name, c.content
      FROM files f JOIN chunks c ON c.file_id = f.id AND c.snapshot_id = f.snapshot_id
     WHERE f.snapshot_id = ${snapshotId} AND f.path ~* '^readme(\\.[a-z]+)?$'
     ORDER BY length(f.path), c.start_line`);
  const out: ContextChunk[] = [];
  let used = 0;
  for (const r of rows) {
    const tokens = estimateTokens([r.content]);
    if (used + tokens > README_BUDGET) break;
    used += tokens;
    out.push({ chunkId: r.id, fileId: r.file_id, path: r.path, startLine: r.start_line, endLine: r.end_line, symbol: r.symbol_name, content: r.content, tokens, reason: "hit", fileRank: 0 });
  }
  return out;
}

/**
 * Overview context (not citable): the Stage 4 repo analysis summary when there
 * is one, then the top-level folder layout. The README stays a citable source.
 */
async function overviewLayout(db: Database, snapshotId: string, lang: "tr" | "en"): Promise<string> {
  const summary = await getRepoSummaryForPrompt(db, snapshotId, lang);
  const layout = await repoLayout(db, snapshotId);
  if (!summary) return layout;
  return ["Automated repository analysis (generated earlier from this snapshot; not a source, cite the <source> blocks):", summary.text, "", "Folders:", layout].join("\n");
}

/** Top-level folder list from paths. */
async function repoLayout(db: Database, snapshotId: string): Promise<string> {
  const rows = await db.execute<{ dir: string; kind: string | null; n: number }>(sql`
    SELECT CASE WHEN array_length(string_to_array(path, '/'), 1) <= 1 THEN '(root)'
                WHEN split_part(path, '/', 1) IN ('src', 'lib', 'packages', 'pkg', 'internal', 'app') AND array_length(string_to_array(path, '/'), 1) > 2
                  THEN split_part(path, '/', 1) || '/' || split_part(path, '/', 2)
                ELSE split_part(path, '/', 1) END AS dir,
           kind, count(*)::int AS n
      FROM files WHERE snapshot_id = ${snapshotId}
     GROUP BY 1, 2`);
  const dirs = new Map<string, Record<string, number>>();
  for (const r of rows) {
    const d = dirs.get(r.dir) ?? {};
    d[r.kind ?? "other"] = (d[r.kind ?? "other"] ?? 0) + r.n;
    dirs.set(r.dir, d);
  }
  return [...dirs.entries()]
    .map(([dir, kinds]) => ({ dir, kinds, total: Object.values(kinds).reduce((a, b) => a + b, 0) }))
    .sort((a, b) => b.total - a.total)
    .slice(0, 40)
    .map((d) => `${d.dir}: ${d.total} files (${Object.entries(d.kinds).map(([k, n]) => `${k} ${n}`).join(", ")})`)
    .join("\n");
}

async function existingPaths(db: Database, snapshotId: string, raw: readonly string[]): Promise<string[]> {
  // Browser history is untrusted: a path with control characters can never match (and NUL breaks the query).
  const paths = raw.filter((p) => !CONTROL_CHARS.test(p));
  if (!paths.length) return [];
  const rows = await db.execute<{ path: string }>(sql`SELECT path FROM files WHERE snapshot_id = ${snapshotId} AND path IN (${sql.join(paths.map((p) => sql`${p}`), sql`, `)})`);
  return rows.map((r) => r.path);
}

/**
 * One question -> SSE events (plan §9.4). Region, live switch and IP quota
 * are checked by the route before this runs.
 */
export async function* answerQuestion(deps: AnswerDeps, input: AnswerInput, trace?: (t: AnswerTrace) => void): AsyncGenerator<AskEvent> {
  const started = performance.now();
  const { db, router } = deps;
  const lang = detectQueryLang(input.question);
  const history = capHistory(input.history);
  const overview = isOverviewQuestion(input.question);
  yield { type: "status", stage: "searching" };

  // Search hints from earlier answers: only paths that exist in this snapshot.
  const hintPaths = await existingPaths(db, input.snapshot.id, [...new Set(history.flatMap((h) => h.paths))].slice(0, 6));
  const hintTerms = hintPaths.map((p) => p.split("/").pop()!.replace(/\.[^.]+$/, ""));
  const searchText = searchTextFor(input.question, history);

  let extraTerms = hintTerms;
  if (deps.expansion === "all" || (deps.expansion === "tr" && lang !== "en")) {
    const e = await expandQuery(router, searchText, { requestId: input.requestId, signal: input.signal, deadlineAt: input.deadlineAt });
    extraTerms = [...hintTerms, ...e.terms];
  }

  let vector: number[];
  try {
    vector = (await embedQuery({ db, embeddings: deps.embeddings, neuronsPerDay: deps.neuronsPerDay, requestId: input.requestId }, searchText, input.signal)).vector;
  } catch (error) {
    if (input.signal?.aborted) return;
    if (error instanceof QueryQuotaError) {
      yield { type: "error", code: "QUOTA_EXHAUSTED", requestId: input.requestId };
      return;
    }
    deps.log?.warn("query embedding failed", { requestId: input.requestId, error: error instanceof Error ? error.name : "unknown" });
    yield { type: "error", code: "UPSTREAM_UNAVAILABLE", requestId: input.requestId };
    return;
  }

  const readme = overview ? await readmeChunks(db, input.snapshot.id) : [];
  const layout = overview ? await overviewLayout(db, input.snapshot.id, lang) : undefined;
  const ctxOpts: ContextOptions = { ...DEFAULT_CONTEXT, ...deps.context };
  const readmeTokens = readme.reduce((n, c) => n + c.tokens, 0);
  const result = await searchSnapshot(db, input.snapshot.id, { text: searchText, vector, extraTerms }, { mode: "hybrid_priority", context: { ...ctxOpts, budgetTokens: ctxOpts.budgetTokens - readmeTokens } });
  let chunks: (ContextChunk & { defines?: string[] })[] = [...readme, ...result.context.filter((c) => !readme.some((r) => r.chunkId === c.chunkId))];
  const promptVersion = deps.prompt ?? CURRENT_ANSWER_PROMPT;
  // answer.v3: add the chunks that assign the options/settings the code in the context reads.
  // They replace the lowest-ranked chunks so the context stays within its budget.
  let settingNames: string[] = [];
  if (promptVersion === ANSWER_V3_VERSION && !overview) {
    const found = await settingDefaults(db, input.snapshot.id, chunks, input.question, (p) => classifyFile(p).kind);
    settingNames = found.names;
    if (found.chunks.length) {
      const extra = found.chunks.reduce((n, c) => n + c.tokens, 0);
      let total = chunks.reduce((n, c) => n + c.tokens, 0);
      const kept = [...chunks];
      while (kept.length > 1 && total + extra > ctxOpts.budgetTokens) total -= kept.pop()!.tokens;
      chunks = [...kept, ...found.chunks];
    }
  }
  const searchMs = Math.round(performance.now() - started);

  const sources: (PromptSource & { kind: SourceKind; defines?: string[] })[] = chunks.map((c, i) => ({ id: `c${i + 1}`, path: c.path, startLine: c.startLine, endLine: c.endLine, content: c.content, kind: classifyFile(c.path).kind, ...(c.defines ? { defines: c.defines } : {}) }));
  const intent = overview ? "overview" : result.intent;
  const byId = new Map(sources.map((s) => [s.id, s]));
  const repo = `${input.snapshot.owner}/${input.snapshot.name}`;
  const promptInput = { repo, commitSha: input.snapshot.commitSha, lang, question: input.question, sources, layout, history: history.map(({ role, content }) => ({ role, content })), intent } as const;
  const system = promptVersion === ANSWER_V3_VERSION ? answerSystemV3(promptInput) : promptVersion === ANSWER_V2_VERSION ? answerSystemV2(promptInput) : answerSystem(promptInput);
  const user = promptVersion === ANSWER_V3_VERSION ? answerUserMessageV3({ ...promptInput, sources }) : promptVersion === ANSWER_V2_VERSION ? answerUserMessageV2({ ...promptInput, sources }) : answerUserMessage(promptInput);
  const parser = new CitationParser(new Set(byId.keys()));
  const traceOut = () => trace?.({ lang, searchText, overview, intent, prompt: promptVersion, sources, dropped: parser.dropped, system, user, settingNames, extraTerms });

  const toEvents = function* (pieces: ReturnType<CitationParser["push"]>): Generator<AskEvent> {
    let text = "";
    for (const p of pieces) {
      if (p.type === "text") text += p.text;
      else if (p.type === "cite") {
        if (p.first) {
          if (text) yield { type: "delta", text };
          text = "";
          const s = byId.get(p.id)!;
          const citation: Citation = { id: p.id, path: s.path, startLine: s.startLine, endLine: s.endLine, url: githubBlobUrl(input.snapshot.owner, input.snapshot.name, input.snapshot.commitSha, s.path, { start: s.startLine, end: s.endLine }) };
          yield { type: "citation", citation };
        }
        text += `[[${p.id}]]`;
      }
    }
    if (text) yield { type: "delta", text };
  };

  const fallback: { model: string; reason: string }[] = [];
  try {
    for await (const ev of router.route("answer", { system, messages: [{ role: "user", content: user }] }, { requestId: input.requestId, signal: input.signal, pinnedModel: input.pinnedModel, snapshotId: input.snapshot.id, deadlineAt: input.deadlineAt })) {
      if (ev.type === "model") {
        fallback.splice(0, fallback.length, ...ev.skipped);
        yield { type: "status", stage: "generating", model: ev.model };
      } else if (ev.type === "text") {
        yield* toEvents(parser.push(ev.text));
      } else {
        yield* toEvents(parser.end());
        if (parser.dropped.length) deps.log?.warn("invalid citations removed", { requestId: input.requestId, count: parser.dropped.length, prompt: promptVersion });
        traceOut();
        yield {
          type: "done",
          model: ev.model,
          noEvidence: parser.noEvidence,
          incomplete: ev.status === "incomplete",
          usage: ev.usage,
          timings: { searchMs, firstTextMs: ev.msToFirstText, totalMs: Math.round(performance.now() - started) },
          fallback,
        };
      }
    }
  } catch (error) {
    traceOut();
    if (!(error instanceof RouterError)) throw error;
    switch (error.code) {
      case "ABORTED":
        return;
      case "RATE_LIMITED":
        yield { type: "error", code: "RATE_LIMITED", requestId: input.requestId, details: { retryAfterSec: error.details.retryAfterSec ?? 60 } };
        return;
      case "QUOTA_EXHAUSTED":
        yield { type: "error", code: "QUOTA_EXHAUSTED", requestId: input.requestId };
        return;
      case "STREAM_INTERRUPTED":
        yield* toEvents(parser.end());
        yield { type: "error", code: "STREAM_INTERRUPTED", requestId: input.requestId, details: { partial: true } };
        return;
      case "SAFETY_BLOCKED":
        yield { type: "error", code: "ANSWER_BLOCKED", requestId: input.requestId };
        return;
      case "UNAVAILABLE":
        // Every model returned 503/timeout: saved answers, like a deadline (not "retry in N s").
        yield { type: "error", code: "UPSTREAM_UNAVAILABLE", requestId: input.requestId };
        return;
      case "DEADLINE":
        deps.log?.warn("answer deadline reached", { requestId: input.requestId, model: error.details.model ?? null });
        yield { type: "error", code: "UPSTREAM_UNAVAILABLE", requestId: input.requestId };
        return;
      default:
        deps.log?.error("answer failed", { requestId: input.requestId, code: error.code, model: error.details.model ?? null });
        yield { type: "error", code: "UPSTREAM_UNAVAILABLE", requestId: input.requestId };
    }
  }
}
