import { env, resolveEmbeddings } from "@/infrastructure/config";
import { createDb } from "@/infrastructure/db";
import { SEARCH_MODES, type SearchMode, embedQuery, searchSnapshot } from "@/modules/search";

/**
 * Searches one snapshot from the command line (Stage 3A, no LLM): prints the
 * ranked files with the lists that found them, and the selected context
 * (path:lines, reason, tokens). Content is not printed.
 * Usage: pnpm search <snapshotId> "question" [--mode hybrid_priority] [--limit 10]
 */
async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const [snapshotId = "", text = ""] = args;
  const flag = (n: string) => (args.indexOf(n) >= 0 ? args[args.indexOf(n) + 1] : undefined);
  const mode = (flag("--mode") ?? "hybrid_priority") as SearchMode;
  if (!/^[0-9a-f-]{36}$/i.test(snapshotId) || !text || !SEARCH_MODES.includes(mode)) throw new Error(`usage: pnpm search <snapshotId> "question" [--mode ${SEARCH_MODES.join("|")}] [--limit 10]`);
  const config = env();
  const embeddings = resolveEmbeddings(config);
  const handle = createDb(config.DATABASE_URL, { max: 4 });
  try {
    const q = mode === "text" ? null : await embedQuery({ db: handle.db, embeddings, neuronsPerDay: embeddings.id === "fake" ? null : config.QUOTA_CF_NEURONS_PER_DAY, requestId: "cli-search" }, text);
    const r = await searchSnapshot(handle.db, snapshotId, { text, vector: q?.vector ?? null }, { mode, limit: Number(flag("--limit") ?? 10) });
    console.log(`lang=${r.lang} intent=${r.intent} mode=${r.mode} embedding=${q ? (q.cached ? "cached" : `${embeddings.id} ${Math.round(q.ms)} ms`) : "none"} search=${r.timings.total} ms`);
    r.files.forEach((f, i) => console.log(`${String(i + 1).padStart(2)}. ${f.path} [${f.kind ?? "?"}] ${JSON.stringify(f.ranks)}${f.translations.length ? ` (+${f.translations.length} translations)` : ""}`));
    console.log(`\ncontext: ${r.context.length} chunks, ${r.contextTokens} tokens`);
    for (const c of r.context) console.log(`  ${c.path}:${c.startLine}-${c.endLine} ${c.reason} #${c.fileRank} ${c.tokens}t${c.symbol ? ` ${c.symbol}` : ""}`);
  } finally {
    await handle.close();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? `${error.name}: ${error.message}` : error);
  process.exit(1);
});
