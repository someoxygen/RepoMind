import { readFileSync } from "node:fs";
import { sql } from "drizzle-orm";
import { env, resolveEmbeddings } from "@/infrastructure/config";
import { createDb } from "@/infrastructure/db";
import { estimateNeurons, estimateTokens } from "@/infrastructure/embeddings";

/**
 * Vector-only retrieval check (no LLM, no full-text): embeds each question as a
 * query and ranks the snapshot's files by their best chunk (exact cosine, ADR-0005).
 * Prints the top 5 files and the rank of the expected file for each question.
 * Usage: pnpm eval:vector <snapshotId> <questions.json>
 */
async function main(): Promise<void> {
  const [snapshotId = "", file = ""] = process.argv.slice(2);
  if (!/^[0-9a-f-]{36}$/i.test(snapshotId) || !file) throw new Error("usage: pnpm eval:vector <snapshotId> <questions.json>");
  const spec = JSON.parse(readFileSync(file, "utf8")) as { questions: { id: string; expected: string; tr: string; en: string }[] };
  const config = env();
  const embeddings = resolveEmbeddings(config);
  if (embeddings.id === "fake") throw new Error("set EMBEDDING_PROVIDER=cloudflare: fake vectors carry no meaning");
  const handle = createDb(config.DATABASE_URL, { max: 1 });
  try {
    const [snap] = await handle.db.execute<{ index_version: string }>(sql`SELECT index_version FROM snapshots WHERE id = ${snapshotId}`);
    if (!snap?.index_version.startsWith(`v1|${embeddings.id}:${embeddings.model}|`)) throw new Error("snapshot was not embedded with the configured provider");

    const asks = spec.questions.flatMap((q) => (["tr", "en"] as const).map((lang) => ({ id: q.id, lang, text: q[lang], expected: q.expected })));
    const { vectors } = await embeddings.embed(asks.map((a) => a.text), "query");
    const rows: { id: string; lang: "tr" | "en"; question: string; expected: string; rank: number | null; top5: { path: string; score: number }[] }[] = [];
    for (const [i, a] of asks.entries()) {
      const ranked = await handle.db.execute<{ path: string; score: number }>(sql`
        SELECT f.path, max(1 - (c.embedding <=> ${JSON.stringify(vectors[i])}::vector)) AS score
          FROM chunks c JOIN files f ON f.id = c.file_id
         WHERE c.snapshot_id = ${snapshotId} AND c.embedding IS NOT NULL
         GROUP BY f.path ORDER BY score DESC`);
      const rank = ranked.findIndex((r) => r.path === a.expected) + 1;
      rows.push({ id: a.id, lang: a.lang, question: a.text, expected: a.expected, rank: rank || null, top5: ranked.slice(0, 5).map((r) => ({ path: r.path, score: +Number(r.score).toFixed(4) })) });
    }
    const hits = (k: number, lang?: string) => rows.filter((r) => (!lang || r.lang === lang) && r.rank !== null && r.rank <= k).length;
    const summary = { questions: rows.length, top1: hits(1), top5: hits(5), trTop5: hits(5, "tr"), enTop5: hits(5, "en"), queryNeuronsEstimated: estimateNeurons(estimateTokens(asks.map((a) => a.text))) };
    console.log(JSON.stringify({ snapshotId, model: embeddings.model, summary, results: rows }, null, 2));
  } finally {
    await handle.close();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? `${error.name}: ${error.message}` : error);
  process.exit(1);
});
