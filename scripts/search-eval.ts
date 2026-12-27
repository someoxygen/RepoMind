import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { sql } from "drizzle-orm";
import { env, resolveEmbeddings, resolveProviders } from "@/infrastructure/config";
import { type Database, createDb } from "@/infrastructure/db";
import { buildRouter, expandQuery } from "@/modules/answer";
import { classifyFile } from "@/modules/indexing";
import { type ContextOptions, DEFAULT_CONTEXT, DEFAULT_TUNING, type SearchMode, type SearchTuning, detectQueryLang, embedQuery, searchSnapshot } from "@/modules/search";

/**
 * Retrieval evaluation for Stage 3A (no LLM). For every question of the
 * chosen split, in TR and EN, ranks files with each method and reports
 * Recall@5 and MRR, split by language, question kind and split.
 *
 * Query vectors come from the real provider through the query embedding
 * cache, so repeated runs cost nothing. Refuses the fake provider.
 *
 * Usage:
 *   pnpm eval:search --split dev|test|all [--methods vector,text,hybrid,hybrid_priority]
 *                    [--tuning tuning.json] [--out result.json] [--latency 5]
 *                    [--questions file.json] [--context tiered|rank]
 *                    [--expand off|tr|all]
 *
 * Stage 3B adds "ctx": the share of questions whose expected file is in the
 * context sent to the model (hybrid_priority with the context options).
 * --expand asks LLM_CHAIN_EXPAND for search terms (real quota, one request
 * per question); answers are cached in evals/search/expansions.json, keyed
 * by question id, language and prompt version, so reruns cost nothing.
 */
interface Question {
  id: string;
  split: "dev" | "test" | "test3b";
  repo: string;
  kind: "code" | "docs";
  expected: string[];
  tr: string;
  en: string;
}

type Method = SearchMode | "vector_raw";
const ALL_METHODS: Method[] = ["vector_raw", "vector", "text", "hybrid", "hybrid_priority"];

interface Row {
  id: string;
  split: string;
  repo: string;
  kind: string;
  lang: "tr" | "en";
  method: Method;
  rank: number | null;
  recall5: number;
  top5: string[];
  intent: string;
  /** Rank of the expected file in each candidate list (diagnostics). */
  lists: Record<string, number>;
  /** Expected file in the model context (last method only). */
  ctxHit: number | null;
  ctxTokens: number | null;
  /** Import neighbours that made it into the context. */
  ctxNeighbors: number | null;
  terms?: string[];
}

interface ExpansionCache {
  [key: string]: { terms: string[]; model: string | null; tokens: number; ms: number; skipped?: string };
}
const EXPANSION_CACHE = "evals/search/expansions.json";

function arg(args: string[], name: string): string | undefined {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
}

/** A translation of the expected docs page counts as the same page. */
const pageKey = (path: string) => classifyFile(path).docGroup ?? path;

async function snapshotFor(db: Database, repo: string, sha: string, embeddingsId: string, model: string): Promise<string> {
  const [owner, name] = repo.split("/");
  const rows = await db.execute<{ id: string }>(sql`
    SELECT s.id FROM snapshots s JOIN repositories r ON r.id = s.repository_id
     WHERE lower(r.owner) = lower(${owner}) AND lower(r.name) = lower(${name}) AND s.commit_sha LIKE ${`${sha}%`}
       AND s.status = 'ready' AND s.index_version LIKE ${`v1|${embeddingsId}:${model}|%`}
     ORDER BY s.ready_at DESC LIMIT 1`);
  if (!rows[0]) throw new Error(`no ready real-embedding snapshot for ${repo}@${sha.slice(0, 7)}`);
  return rows[0].id;
}

function percentile(values: number[], p: number): number {
  const s = [...values].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.ceil((p / 100) * s.length) - 1)] ?? 0;
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const split = (arg(args, "--split") ?? "dev") as "dev" | "test" | "test3b" | "all";
  const contextOpts: ContextOptions = {
    ...DEFAULT_CONTEXT,
    allocation: (arg(args, "--context") ?? DEFAULT_CONTEXT.allocation) as ContextOptions["allocation"],
    budgetTokens: Number(arg(args, "--budget") ?? DEFAULT_CONTEXT.budgetTokens),
  };
  const expandMode = (arg(args, "--expand") ?? "off") as "off" | "tr" | "all";
  const methods = (arg(args, "--methods")?.split(",") ?? ALL_METHODS) as Method[];
  const tuningFile = arg(args, "--tuning");
  const tuning: SearchTuning = tuningFile ? { ...DEFAULT_TUNING, ...(JSON.parse(readFileSync(tuningFile, "utf8")) as Partial<SearchTuning>) } : DEFAULT_TUNING;
  const latencyRuns = Number(arg(args, "--latency") ?? 0);
  const out = arg(args, "--out");
  const file = arg(args, "--questions") ?? "evals/search/questions.json";

  const spec = JSON.parse(readFileSync(file, "utf8")) as { repos: Record<string, string>; questions: Question[] };
  const questions = spec.questions.filter((q) => split === "all" || q.split === split);
  const config = env();
  const embeddings = resolveEmbeddings(config);
  if (embeddings.id === "fake") throw new Error("set EMBEDDING_PROVIDER=cloudflare: fake vectors carry no meaning");
  const handle = createDb(config.DATABASE_URL, { max: 4 });
  const { db } = handle;
  try {
    const snapshots: Record<string, string> = {};
    for (const [repo, sha] of Object.entries(spec.repos)) snapshots[repo] = await snapshotFor(db, repo, sha, embeddings.id, embeddings.model);

    const deps = { db, embeddings, neuronsPerDay: config.QUOTA_CF_NEURONS_PER_DAY, requestId: "eval-search" };
    let embedded = 0;
    const vectors = new Map<string, number[]>();
    for (const q of questions)
      for (const lang of ["tr", "en"] as const) {
        const e = await embedQuery(deps, q[lang]);
        if (!e.cached) embedded++;
        vectors.set(`${q.id}:${lang}`, e.vector);
      }

    // Query expansion (cached). "tr" expands only non-English questions.
    const cache: ExpansionCache = existsSync(EXPANSION_CACHE) ? (JSON.parse(readFileSync(EXPANSION_CACHE, "utf8")) as ExpansionCache) : {};
    const expansions = new Map<string, string[]>();
    let expandCalls = 0;
    if (expandMode !== "off") {
      const router = buildRouter(config, db, resolveProviders(config).llm, { recordUsage: true });
      for (const q of questions)
        for (const lang of ["tr", "en"] as const) {
          if (expandMode === "tr" && detectQueryLang(q[lang]) === "en") continue;
          const key = `expand.v1:${router.chain("expand").join(">")}:${q.id}:${lang}`;
          if (!cache[key]) {
            let e = await expandQuery(router, q[lang], { requestId: `eval-expand-${q.id}-${lang}` });
            // Per-minute limit (8 RPM on 3.1 Flash-Lite): wait for the next minute window and retry, never switch model.
            for (let tries = 0; e.skipped === "RATE_LIMITED" && tries < 3; tries++) {
              await new Promise((r) => setTimeout(r, 61_000));
              e = await expandQuery(router, q[lang], { requestId: `eval-expand-${q.id}-${lang}-r${tries + 1}` });
            }
            expandCalls++;
            if (e.skipped) throw new Error(`expansion failed (${e.skipped}); not caching`);
            cache[key] = e;
            writeFileSync(EXPANSION_CACHE, `${JSON.stringify(cache, null, 2)}\n`);
          }
          expansions.set(`${q.id}:${lang}`, cache[key]!.terms);
        }
    }

    const rows: Row[] = [];
    for (const q of questions)
      for (const lang of ["tr", "en"] as const)
        for (const method of methods) {
          const mode: SearchMode = method === "vector_raw" ? "vector" : method;
          const withContext = method === methods[methods.length - 1];
          const terms = expansions.get(`${q.id}:${lang}`);
          const result = await searchSnapshot(db, snapshots[q.repo]!, { text: q[lang], vector: vectors.get(`${q.id}:${lang}`)!, extraTerms: terms }, { mode, limit: 100, dedupe: method !== "vector_raw", tuning, context: withContext ? contextOpts : null });
          const expected = new Set(q.expected.map(pageKey));
          const keys = result.files.map((f) => new Set([f.path, ...f.translations].map(pageKey)));
          const rank = keys.findIndex((k) => [...k].some((p) => expected.has(p))) + 1;
          const found5 = new Set(keys.slice(0, 5).flatMap((k) => [...k].filter((p) => expected.has(p))));
          const hit = rank ? result.files[rank - 1]! : null;
          const inCtx = new Set(result.context.map((c) => pageKey(c.path)));
          const ctxHit = withContext ? [...expected].filter((p) => inCtx.has(p)).length / expected.size : null;
          rows.push({ id: q.id, split: q.split, repo: q.repo, kind: q.kind, lang, method, rank: rank || null, recall5: found5.size / expected.size, top5: result.files.slice(0, 5).map((f) => f.path), intent: result.intent, lists: hit?.ranks ?? {}, ctxHit, ctxTokens: withContext ? result.contextTokens : null, ctxNeighbors: withContext ? new Set(result.context.filter((c) => c.reason === "neighbor").map((c) => c.fileId)).size : null, ...(terms ? { terms } : {}) });
        }

    const metric = (sel: Row[]) => {
      const c = sel.filter((r) => r.ctxHit !== null);
      return {
        n: sel.length,
        recall5: sel.length ? sel.reduce((n, r) => n + r.recall5, 0) / sel.length : 0,
        mrr: sel.length ? sel.reduce((n, r) => n + (r.rank ? 1 / r.rank : 0), 0) / sel.length : 0,
        ...(c.length ? { ctx: c.reduce((n, r) => n + r.ctxHit!, 0) / c.length, ctxTokensAvg: Math.round(c.reduce((n, r) => n + r.ctxTokens!, 0) / c.length), neighborsAvg: c.reduce((n, r) => n + r.ctxNeighbors!, 0) / c.length } : {}),
      };
    };
    const groups: Record<string, (r: Row) => boolean> = {
      all: () => true,
      tr: (r) => r.lang === "tr",
      en: (r) => r.lang === "en",
      code: (r) => r.kind === "code",
      docs: (r) => r.kind === "docs",
      dev: (r) => r.split === "dev",
      test: (r) => r.split === "test",
      test3b: (r) => r.split === "test3b",
    };
    const table: Record<string, Record<string, ReturnType<typeof metric>>> = {};
    for (const m of methods) {
      table[m] = {};
      for (const [g, f] of Object.entries(groups)) {
        const sel = rows.filter((r) => r.method === m && f(r));
        if (sel.length) table[m][g] = metric(sel);
      }
    }

    let latency: Record<string, unknown> | undefined;
    if (latencyRuns > 0) {
      // Full pipeline (all four lists + context selection), cached query vectors.
      latency = {};
      for (const [repo, snapshotId] of Object.entries(snapshots)) {
        const qs = questions.filter((q) => q.repo === repo);
        if (!qs.length) continue;
        const totals: number[] = [];
        const ctxTokens: number[] = [];
        for (let i = 0; i < latencyRuns; i++)
          for (const q of qs)
            for (const lang of ["tr", "en"] as const) {
              const r = await searchSnapshot(db, snapshotId, { text: q[lang], vector: vectors.get(`${q.id}:${lang}`)! }, { mode: "hybrid_priority", tuning, context: contextOpts });
              if (i > 0 || latencyRuns === 1) totals.push(r.timings.total!);
              ctxTokens.push(r.contextTokens);
            }
        const [chunks] = await db.execute<{ n: number }>(sql`SELECT count(*)::int AS n FROM chunks WHERE snapshot_id = ${snapshotId}`);
        latency[repo] = { snapshotId, chunks: chunks?.n, searches: totals.length, p50ms: percentile(totals, 50), p95ms: percentile(totals, 95), maxContextTokens: Math.max(...ctxTokens) };
      }
    }

    const report = { split, methods, tuning, context: contextOpts, expand: expandMode, expandCalls, snapshots, queryEmbeddingsCalled: embedded, table, latency, rows };
    if (out) writeFileSync(out, `${JSON.stringify(report, null, 2)}\n`);
    const pct = (x: number) => `${(x * 100).toFixed(1)}%`;
    console.log(`split=${split} questions=${questions.length} x2 langs, new query embeddings=${embedded}, expand=${expandMode} (new LLM calls ${expandCalls}), context=${contextOpts.allocation} budget=${contextOpts.budgetTokens}`);
    console.log(["method", ...Object.keys(groups)].join("\t"));
    for (const m of methods) console.log([m, ...Object.keys(groups).map((g) => (table[m]![g] ? `${pct(table[m]![g]!.recall5)}/${table[m]![g]!.mrr.toFixed(3)}` : "-"))].join("\t"));
    const last = methods[methods.length - 1]!;
    console.log(`context hit (${last}): ${Object.keys(groups).map((g) => (table[last]![g]?.ctx !== undefined ? `${g} ${pct(table[last]![g]!.ctx!)}` : "")).filter(Boolean).join("  ")}  avg tokens ${table[last]!.all?.ctxTokensAvg}  avg neighbours ${table[last]!.all?.neighborsAvg?.toFixed(2)}`);
    const ctxMiss = rows.filter((r) => r.ctxHit !== null && r.ctxHit < 1);
    if (ctxMiss.length) console.log(`context misses: ${ctxMiss.map((r) => `${r.id}:${r.lang}(rank ${r.rank ?? "-"})`).join(", ")}`);
    if (latency) console.log(JSON.stringify(latency, null, 2));
    const misses = rows.filter((r) => r.method === methods[methods.length - 1] && (r.rank === null || r.rank > 5));
    if (misses.length) console.log(`\nmisses (${methods[methods.length - 1]}):\n${misses.map((r) => `${r.id} ${r.lang} rank=${r.rank ?? "-"} intent=${r.intent} lists=${JSON.stringify(r.lists)} top5=${r.top5.join(", ")}`).join("\n")}`);
  } finally {
    await handle.close();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? `${error.name}: ${error.message}` : error);
  process.exit(1);
});
