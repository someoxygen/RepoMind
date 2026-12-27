import { readFileSync, writeFileSync } from "node:fs";
import { sql } from "drizzle-orm";
import { env, resolveEmbeddings } from "@/infrastructure/config";
import { type Database, createDb } from "@/infrastructure/db";
import { classifyFile } from "@/modules/indexing";
import { DEFAULT_CONTEXT, DEFAULT_TUNING, type SearchMode, type SearchTuning, embedQuery, searchSnapshot } from "@/modules/search";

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
 */
interface Question {
  id: string;
  split: "dev" | "test";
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
}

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
     WHERE lower(r.owner) = lower(${owner}) AND lower(r.name) = lower(${name}) AND s.commit_sha = ${sha}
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
  const split = (arg(args, "--split") ?? "dev") as "dev" | "test" | "all";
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

    const rows: Row[] = [];
    for (const q of questions)
      for (const lang of ["tr", "en"] as const)
        for (const method of methods) {
          const mode: SearchMode = method === "vector_raw" ? "vector" : method;
          const result = await searchSnapshot(db, snapshots[q.repo]!, { text: q[lang], vector: vectors.get(`${q.id}:${lang}`)! }, { mode, limit: 100, dedupe: method !== "vector_raw", tuning, context: null });
          const expected = new Set(q.expected.map(pageKey));
          const keys = result.files.map((f) => new Set([f.path, ...f.translations].map(pageKey)));
          const rank = keys.findIndex((k) => [...k].some((p) => expected.has(p))) + 1;
          const found5 = new Set(keys.slice(0, 5).flatMap((k) => [...k].filter((p) => expected.has(p))));
          const hit = rank ? result.files[rank - 1]! : null;
          rows.push({ id: q.id, split: q.split, repo: q.repo, kind: q.kind, lang, method, rank: rank || null, recall5: found5.size / expected.size, top5: result.files.slice(0, 5).map((f) => f.path), intent: result.intent, lists: hit?.ranks ?? {} });
        }

    const metric = (sel: Row[]) => ({ n: sel.length, recall5: sel.length ? sel.reduce((n, r) => n + r.recall5, 0) / sel.length : 0, mrr: sel.length ? sel.reduce((n, r) => n + (r.rank ? 1 / r.rank : 0), 0) / sel.length : 0 });
    const groups: Record<string, (r: Row) => boolean> = {
      all: () => true,
      tr: (r) => r.lang === "tr",
      en: (r) => r.lang === "en",
      code: (r) => r.kind === "code",
      docs: (r) => r.kind === "docs",
      dev: (r) => r.split === "dev",
      test: (r) => r.split === "test",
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
              const r = await searchSnapshot(db, snapshotId, { text: q[lang], vector: vectors.get(`${q.id}:${lang}`)! }, { mode: "hybrid_priority", tuning, context: DEFAULT_CONTEXT });
              if (i > 0 || latencyRuns === 1) totals.push(r.timings.total!);
              ctxTokens.push(r.contextTokens);
            }
        const [chunks] = await db.execute<{ n: number }>(sql`SELECT count(*)::int AS n FROM chunks WHERE snapshot_id = ${snapshotId}`);
        latency[repo] = { snapshotId, chunks: chunks?.n, searches: totals.length, p50ms: percentile(totals, 50), p95ms: percentile(totals, 95), maxContextTokens: Math.max(...ctxTokens) };
      }
    }

    const report = { split, methods, tuning, snapshots, queryEmbeddingsCalled: embedded, table, latency, rows };
    if (out) writeFileSync(out, `${JSON.stringify(report, null, 2)}\n`);
    const pct = (x: number) => `${(x * 100).toFixed(1)}%`;
    console.log(`split=${split} questions=${questions.length} x2 langs, new query embeddings=${embedded}`);
    console.log(["method", ...Object.keys(groups)].join("\t"));
    for (const m of methods) console.log([m, ...Object.keys(groups).map((g) => (table[m]![g] ? `${pct(table[m]![g]!.recall5)}/${table[m]![g]!.mrr.toFixed(3)}` : "-"))].join("\t"));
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
