import { env } from "@/infrastructure/config";
import { CLOUDFLARE_MAX_BATCH, CloudflareEmbeddingProvider, EmbeddingApiError, estimateNeurons, estimateTokens } from "@/infrastructure/embeddings";
import { MAX_EMBEDDING_INPUT_CHARS, embeddingInputWeight } from "@/modules/indexing";

/**
 * Real-call checks for Cloudflare bge-m3 (Stage 2 acceptance). Prints only
 * shapes, dimensions, HTTP statuses and error codes; never keys or content.
 *  1. dimension of a single embedding (must be 1024; otherwise stop);
 *  2. a batch of 100 succeeds and a batch of 101 is rejected by the API;
 *  3. long inputs are never silently cut: the largest input we send
 *     (MAX_EMBEDDING_INPUT_CHARS) changes when only its last line changes,
 *     and an input far beyond the model context fails instead of truncating;
 *  4. the input weight (non-ASCII counted 3x) keeps dense scripts inside the
 *     context: CJK text at exactly the maximum weight must be accepted.
 * Usage: pnpm embeddings:probe   (costs roughly 60-120 neurons)
 */
async function main(): Promise<void> {
  const config = env();
  if (!config.CLOUDFLARE_ACCOUNT_ID || !config.CLOUDFLARE_API_TOKEN) throw new Error("CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN must be set in .env");
  const accountId = config.CLOUDFLARE_ACCOUNT_ID;
  const token = config.CLOUDFLARE_API_TOKEN;
  // Dimension check uses a provider without the dimension guard, to see the real value.
  const raw = async (body: unknown) => {
    const res = await fetch(`https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/run/${config.EMBEDDING_MODEL}`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify(body),
      redirect: "error",
      signal: AbortSignal.timeout(120_000),
    });
    const json = (await res.json().catch(() => null)) as { success?: boolean; errors?: { code?: number; message?: string }[]; result?: { shape?: number[]; data?: number[][]; pooling?: string } } | null;
    return { status: res.status, json };
  };
  const report: Record<string, unknown> = { model: config.EMBEDDING_MODEL, configuredDimensions: config.EMBEDDING_DIM };
  let neurons = 0;
  const spend = (texts: string[]) => (neurons += estimateNeurons(estimateTokens(texts)));

  // 1. Dimension and response shape.
  const one = await raw({ text: ["function add(a, b) { return a + b; }"], truncate_inputs: false });
  spend(["function add(a, b) { return a + b; }"]);
  const dims = one.json?.result?.data?.[0]?.length ?? null;
  report.single = { status: one.status, success: one.json?.success, resultKeys: Object.keys(one.json?.result ?? {}), shape: one.json?.result?.shape, dimensions: dims };
  if (dims !== config.EMBEDDING_DIM) {
    report.verdict = `STOP: dimension is ${dims}, expected ${config.EMBEDDING_DIM}. Schema not changed.`;
    console.log(JSON.stringify(report, null, 2));
    process.exit(2);
  }

  const provider = new CloudflareEmbeddingProvider({ accountId, apiToken: token, model: config.EMBEDDING_MODEL, dimensions: config.EMBEDDING_DIM });

  // 2. Batch limits.
  const batch = Array.from({ length: CLOUDFLARE_MAX_BATCH }, (_, i) => `const value${i} = ${i};`);
  const t0 = Date.now();
  const ok = await provider.embed(batch, "document");
  spend(batch);
  report.batch100 = { vectors: ok.vectors.length, ms: Date.now() - t0 };
  const over = await raw({ text: [...batch, "const extra = 1;"], truncate_inputs: false });
  spend([...batch, "x"]);
  report.batch101 = { status: over.status, success: over.json?.success ?? null, errorCodes: (over.json?.errors ?? []).map((e) => e.code) };

  // 3. Long inputs. Code-like lines, ~3 chars per token.
  const line = (i: number) => `  const item${i} = compute(items[${i}], options.depth + ${i % 7}); // step ${i}\n`;
  const build = (chars: number, tail: string) => {
    let s = "";
    for (let i = 0; s.length < chars - tail.length; i++) s += line(i);
    return s.slice(0, chars - tail.length) + tail;
  };
  const a = build(MAX_EMBEDDING_INPUT_CHARS, "\nreturn alpha;\n");
  const b = build(MAX_EMBEDDING_INPUT_CHARS, "\nthrow new Error('beta');\n");
  const [va, vb] = (await provider.embed([a, b], "document")).vectors;
  spend([a, b]);
  report.maxInput = { chars: a.length, estimatedTokens: estimateTokens([a]), tailChangesVector: cosine(va!, vb!) < 0.999999, cosine: +cosine(va!, vb!).toFixed(6) };

  // Far beyond the 8192-token model context (~40k chars of code ~ 13k tokens).
  const huge = build(40_000, "\nreturn gamma;\n");
  const hugeAlt = build(40_000, "\nthrow new Error('delta');\n");
  try {
    const [vh, vh2] = (await provider.embed([huge, hugeAlt], "document")).vectors;
    spend([huge, hugeAlt]);
    report.beyondContext = { accepted: true, tailChangesVector: cosine(vh!, vh2!) < 0.999999, cosine: +cosine(vh!, vh2!).toFixed(6) };
  } catch (e) {
    spend([huge, hugeAlt]);
    report.beyondContext = { accepted: false, status: e instanceof EmbeddingApiError ? e.status : null, codes: e instanceof EmbeddingApiError ? e.codes : [], inputTooLong: e instanceof EmbeddingApiError ? e.isInputTooLong : null };
  }

  // 4. Dense script at the maximum weight (4,000 CJK chars = weight 12,000).
  const cjkUnit = "数据处理函数返回用户信息并检查权限设置";
  let cjk = "";
  while (embeddingInputWeight(cjk + cjkUnit) <= MAX_EMBEDDING_INPUT_CHARS) cjk += cjkUnit;
  try {
    await provider.embed([cjk], "document");
    spend([cjk]);
    report.denseScript = { accepted: true, chars: cjk.length, weight: embeddingInputWeight(cjk) };
  } catch (e) {
    spend([cjk]);
    report.denseScript = { accepted: false, chars: cjk.length, weight: embeddingInputWeight(cjk), inputTooLong: e instanceof EmbeddingApiError ? e.isInputTooLong : null };
  }
  report.estimatedNeuronsSpent = neurons;
  console.log(JSON.stringify(report, null, 2));
}

function cosine(a: number[], b: number[]): number {
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i]! * b[i]!;
    na += a[i]! * a[i]!;
    nb += b[i]! * b[i]!;
  }
  return dot / Math.sqrt(na * nb);
}

main().catch((error: unknown) => {
  console.error(error instanceof EmbeddingApiError ? `${error.name}: ${error.message}` : error instanceof Error ? `${error.name}: ${error.message}` : error);
  process.exit(1);
});
