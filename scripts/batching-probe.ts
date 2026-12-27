import { sql } from "drizzle-orm";
import { env, resolveEmbeddings } from "@/infrastructure/config";
import { createDb, usageEvents } from "@/infrastructure/db";
import { CLOUDFLARE_MAX_PADDED_TOKENS, EmbeddingApiError, estimateNeurons, estimateTokens, inputWeight } from "@/infrastructure/embeddings";
import { embeddingInput, packBatch, paddedTokens } from "@/modules/indexing";
import { type CounterKey, commitQuota, reserveQuota, utcDayStart } from "@/modules/usage";

/**
 * Live check of the embedding request packing (Stage 3A, step 2) on a small,
 * mixed Chinese + English sample: real chunks of an indexed snapshot
 * (axios docs/zh/** and English code), sorted and packed exactly as the
 * embed stage does (packBatch, provider budget). Only the heaviest few
 * requests are sent. A refused request is reported with the provider's real
 * token count and is not retried. Prints counts only, never content.
 *
 * Usage: EMBEDDING_PROVIDER=cloudflare pnpm batching:probe <snapshotId> [--requests 3] [--max-neurons 200] [--longest-chinese] [--dry-run]
 * Worst case cost: requests x 60,000 tokens (anything larger is refused) = 65 neurons each.
 */
const NON_ASCII = /[^\x00-\x7f]/g;

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const snapshotId = args[0] ?? "";
  const flag = (name: string, fallback: number) => {
    const i = args.indexOf(name);
    return i >= 0 ? Number(args[i + 1]) : fallback;
  };
  const requests = flag("--requests", 3);
  const maxNeurons = flag("--max-neurons", 200);
  if (!/^[0-9a-f-]{36}$/i.test(snapshotId)) throw new Error("usage: pnpm batching:probe <snapshotId> [--requests 3] [--max-neurons 200]");

  const config = env();
  const embeddings = resolveEmbeddings(config);
  if (embeddings.id === "fake") throw new Error("set EMBEDDING_PROVIDER=cloudflare");
  const budget = embeddings.maxBatchTokens;
  if (!budget) throw new Error("provider has no padded-token budget");
  // Worst case per request is the provider's hard limit; refuse to start if that could exceed the cap.
  const worstCase = requests * estimateNeurons(CLOUDFLARE_MAX_PADDED_TOKENS);
  if (worstCase > maxNeurons) throw new Error(`worst case ${worstCase} neurons exceeds --max-neurons ${maxNeurons}`);

  const handle = createDb(config.DATABASE_URL, { max: 1 });
  try {
    const rows = await handle.db.execute<{ path: string; parent: string | null; symbol: string | null; content: string; hash: string }>(sql`
      SELECT f.path, c.parent_symbol AS parent, c.symbol_name AS symbol, c.content, c.embedding_input_hash AS hash
        FROM chunks c JOIN files f ON f.id = c.file_id
       WHERE c.snapshot_id = ${snapshotId}
         AND (f.path LIKE 'docs/zh/%' OR (f.path LIKE 'lib/%' AND f.path LIKE '%.js'))`);
    if (rows.length === 0) throw new Error("no chunks: expected an axios snapshot (docs/zh/** and lib/**/*.js)");
    // Same order as the embed stage: UTF-8 byte length, then hash.
    const items = rows
      .map((r) => ({ text: embeddingInput(r.path, r.parent, r.symbol, r.content), zh: r.path.startsWith("docs/zh/"), hash: r.hash }))
      .sort((a, b) => Buffer.byteLength(a.text) - Buffer.byteLength(b.text) || (a.hash < b.hash ? -1 : 1));

    // Pack the whole pool, then send the heaviest requests that mix both languages.
    const packed: (typeof items)[] = [];
    for (let rest = items; rest.length > 0; ) {
      const batch = packBatch(rest, 100, budget);
      packed.push(batch);
      rest = rest.slice(batch.length);
    }
    const mixed = packed.filter((b) => b.some((x) => x.zh) && b.some((x) => !x.zh));
    // --longest-chinese: only requests whose longest input (by weight) is Chinese, the case that was refused before.
    const longestIsZh = (b: typeof items) => b.reduce((a, x) => (inputWeight(x.text) > inputWeight(a.text) ? x : a)).zh;
    const pool = args.includes("--longest-chinese") ? mixed.filter(longestIsZh) : mixed;
    const chosen = [...pool].sort((a, b) => paddedTokens(b.map((x) => x.text)) - paddedTokens(a.map((x) => x.text))).slice(0, requests);

    if (args.includes("--dry-run")) {
      console.log(JSON.stringify({ pool: items.length, packed: packed.length, mixed: mixed.length, chosen: chosen.map((b) => ({ texts: b.length, zh: b.filter((x) => x.zh).length, padded: paddedTokens(b.map((x) => x.text)), neurons: estimateNeurons(paddedTokens(b.map((x) => x.text))) })) }, null, 2));
      return;
    }
    const key: CounterKey = { provider: embeddings.id, model: embeddings.model, scope: "model", window: "day", windowStart: utcDayStart(), limitRequests: null, limitTokens: config.QUOTA_CF_NEURONS_PER_DAY };
    const results = [];
    let neuronsReserved = 0;
    for (const batch of chosen) {
      const texts = batch.map((x) => x.text);
      const padded = paddedTokens(texts);
      const longest = batch.reduce((a, b) => (inputWeight(b.text) > inputWeight(a.text) ? b : a));
      const neurons = estimateNeurons(padded);
      const reservation = await reserveQuota(handle.db, { keys: [key], requests: 1, tokens: neurons, requestId: "batching-probe" });
      if (!reservation) throw new Error("daily neuron quota would be exceeded; stopped before sending");
      const started = Date.now();
      let status = "ok";
      let refusal: { kind: string; reportedTokens: number | null; codes: number[] } | null = null;
      try {
        const out = await embeddings.embed(texts, "document");
        if (out.vectors.length !== texts.length) status = "wrong_count";
      } catch (error) {
        status = "error";
        if (error instanceof EmbeddingApiError) refusal = { kind: error.sizeError ?? `http_${error.status}`, reportedTokens: error.reportedTokens, codes: error.codes };
        else throw error;
      }
      const ms = Date.now() - started;
      await commitQuota(handle.db, reservation);
      await handle.db.insert(usageEvents).values({ requestId: "batching-probe", operation: "embed_probe", provider: embeddings.id, requestedModel: embeddings.model, usedModel: embeddings.model, inputTokens: estimateTokens(texts), neurons, durationMs: ms, status });
      neuronsReserved += neurons;
      results.push({
        texts: texts.length,
        chineseTexts: batch.filter((x) => x.zh).length,
        englishTexts: batch.filter((x) => !x.zh).length,
        longest: { chinese: longest.zh, chars: longest.text.length, nonAscii: (longest.text.match(NON_ASCII) ?? []).length, weight: inputWeight(longest.text), estimatedTokens: estimateTokens([longest.text]) },
        estimatedPaddedTokens: padded,
        budget,
        providerLimit: CLOUDFLARE_MAX_PADDED_TOKENS,
        status,
        refusal,
        ms,
        neuronsEstimated: neurons,
      });
    }
    const summary = {
      snapshotId,
      model: embeddings.model,
      pool: { chunks: items.length, chinese: items.filter((x) => x.zh).length, english: items.filter((x) => !x.zh).length, packedRequests: packed.length, mixedRequests: mixed.length },
      sent: results.length,
      accepted: results.filter((r) => r.status === "ok").length,
      refused: results.filter((r) => r.status !== "ok").length,
      neuronsEstimated: neuronsReserved,
      neuronsWorstCase: worstCase,
    };
    console.log(JSON.stringify({ summary, requests: results }, null, 2));
  } finally {
    await handle.close();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? `${error.name}: ${error.message}` : error);
  process.exit(1);
});
