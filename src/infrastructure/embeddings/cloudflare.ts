import { z } from "zod";
import type { EmbeddingKind, EmbeddingProvider, EmbeddingResult } from "./types";

/**
 * Cloudflare Workers AI REST client for @cf/baai/bge-m3.
 *
 * Verified from docs (2026-12-27): text may be a string or an array of at most
 * 100 strings; `truncate_inputs` defaults to false. The response shape is NOT
 * documented, so it is validated strictly here and confirmed by a real call
 * (`pnpm embeddings:probe`). We always send `truncate_inputs: false` so an
 * over-long input fails loudly instead of being cut silently.
 * Probe 2026-12-27: 1024 dimensions; a batch of 101 was accepted despite the
 * documented 100, so 100 stays our own cap; a 49k-char input was rejected
 * (HTTP 400, code 8007, 16,803 > 8,192 tokens); see CLOUDFLARE_MAX_PADDED_TOKENS
 * for the per-request limit.
 */
export const CLOUDFLARE_MAX_BATCH = 100;
/**
 * Per-request limit measured live (2026-12-27): every input is padded to the
 * longest one, and the padded total (texts x longest) must stay <= 60,000 tokens.
 * 31 texts with one ~2,100-token input were rejected at 65,255 tokens.
 */
export const CLOUDFLARE_MAX_PADDED_TOKENS = 60_000;
/**
 * Our budget in *estimated* tokens (estimateTokens). 48,000 was too tight in the
 * first real run (31 of 277 requests refused, mostly Chinese docs before weighting);
 * 40,000 leaves 1.5x room. Refusals are halved and logged with the real count.
 */
export const CLOUDFLARE_BATCH_TOKEN_BUDGET = 40_000;

const responseSchema = z.object({
  success: z.boolean(),
  errors: z.array(z.object({ code: z.number().optional(), message: z.string().optional() }).loose()).default([]),
  result: z
    .object({
      shape: z.array(z.number().int()).optional(),
      data: z.array(z.array(z.number())),
    })
    .loose()
    .nullable()
    .optional(),
});

const errorSchema = z.object({
  success: z.boolean().optional(),
  errors: z.array(z.object({ code: z.number().optional(), message: z.string().optional() }).loose()).default([]),
});

export class EmbeddingApiError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    /** Cloudflare error codes only; never request content. */
    public readonly codes: number[] = [],
    /** Why the provider refused the request's size: one input over the model context
     *  (we never truncate: truncate_inputs=false), or the whole padded batch over its limit. */
    public readonly sizeError: "input_too_long" | "batch_too_large" | null = null,
    /** Real (padded) token count the provider reported in a size refusal, for calibration. */
    public readonly reportedTokens: number | null = null,
  ) {
    super(message);
    this.name = "EmbeddingApiError";
  }

  /** Daily free allocation exhausted or rate limited. 4006 is the code seen for the
   *  daily neuron limit in community reports; NOT verified in official docs. */
  get isQuota(): boolean {
    return this.status === 429 || this.codes.includes(4006);
  }

  get isInputTooLong(): boolean {
    return this.sizeError === "input_too_long";
  }

  get isBatchTooLarge(): boolean {
    return this.sizeError === "batch_too_large";
  }
}

export interface CloudflareOptions {
  accountId: string;
  apiToken: string;
  model: string;
  dimensions: number;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

export class CloudflareEmbeddingProvider implements EmbeddingProvider {
  readonly id = "cloudflare";
  readonly model: string;
  readonly dimensions: number;
  readonly maxBatchTokens = CLOUDFLARE_BATCH_TOKEN_BUDGET;
  private readonly url: string;
  private readonly fetchImpl: typeof fetch;

  constructor(private readonly options: CloudflareOptions) {
    this.model = options.model;
    this.dimensions = options.dimensions;
    if (!/^[a-f0-9]{32}$/i.test(options.accountId)) throw new Error("CLOUDFLARE_ACCOUNT_ID has an unexpected format");
    // URL is built from validated parts only.
    this.url = `https://api.cloudflare.com/client/v4/accounts/${options.accountId}/ai/run/${options.model}`;
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  async embed(texts: string[], _kind: EmbeddingKind, signal?: AbortSignal): Promise<EmbeddingResult> {
    if (texts.length === 0) return { vectors: [], usage: { tokens: 0 } };
    if (texts.length > CLOUDFLARE_MAX_BATCH) throw new Error(`batch of ${texts.length} exceeds ${CLOUDFLARE_MAX_BATCH}`);
    if (texts.some((t) => t.length === 0)) throw new Error("empty embedding input");

    const timeout = AbortSignal.timeout(this.options.timeoutMs ?? 60_000);
    const res = await this.fetchImpl(this.url, {
      method: "POST",
      headers: { authorization: `Bearer ${this.options.apiToken}`, "content-type": "application/json" },
      body: JSON.stringify({ text: texts, truncate_inputs: false }),
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      redirect: "error",
    });

    let json: unknown;
    try {
      json = await res.json();
    } catch {
      throw new EmbeddingApiError(`non-JSON response (HTTP ${res.status})`, res.status);
    }
    // Errors first: a failed response carries `result: {}` (no data), which is not a shape problem.
    const failure = errorSchema.safeParse(json);
    if (failure.success && (!res.ok || failure.data.success === false)) {
      const codes = failure.data.errors.flatMap((e) => (e.code === undefined ? [] : [e.code]));
      // Seen live (2026-12-27), both HTTP 400 with code 8007:
      //   "AiError: Sequence too long: 16803 > 8192"                       -> one input too long
      //   "AiError: Max context reached 137728 tokens but model supports only 60000" -> padded batch too large
      // Messages are matched here and never stored or logged (they echo a request id).
      const messages = failure.data.errors.map((e) => e.message ?? "");
      const sizeError =
        res.status !== 400 ? null : messages.some((m) => /sequence too long/i.test(m)) ? "input_too_long" : messages.some((m) => /max context reached/i.test(m)) ? "batch_too_large" : null;
      const reported = messages.map((m) => /(?:max context reached|sequence too long:)\s*(\d+)/i.exec(m)?.[1]).find(Boolean);
      throw new EmbeddingApiError(`embedding request failed (HTTP ${res.status}, codes ${codes.join(",") || "none"}${sizeError ? `, ${sizeError.replaceAll("_", " ")}` : ""})`, res.status, codes, sizeError, reported ? Number(reported) : null);
    }
    if (!res.ok) throw new EmbeddingApiError(`embedding request failed (HTTP ${res.status})`, res.status);
    const parsed = responseSchema.safeParse(json);
    if (!parsed.success) throw new EmbeddingApiError(`unexpected response shape (HTTP ${res.status})`, res.status);
    const body = parsed.data;
    const codes = body.errors.flatMap((e) => (e.code === undefined ? [] : [e.code]));
    if (!res.ok || !body.success || !body.result) {
      throw new EmbeddingApiError(`embedding request failed (HTTP ${res.status}, codes ${codes.join(",") || "none"})`, res.status, codes);
    }

    const vectors = body.result.data;
    if (vectors.length !== texts.length) {
      throw new EmbeddingApiError(`expected ${texts.length} vectors, got ${vectors.length}`, res.status);
    }
    for (const v of vectors) {
      if (v.length !== this.dimensions) {
        throw new EmbeddingApiError(`expected ${this.dimensions} dimensions, got ${v.length}`, res.status);
      }
    }
    // The API does not report token usage; callers estimate it (plan §5.2 rule 7).
    return { vectors, usage: { tokens: estimateTokens(texts) } };
  }
}

/**
 * Input weight: UTF-16 code units with every non-ASCII unit counted 3 times.
 * Code is ~3 chars/token, but CJK is ~1 token/char (axios docs/zh, 2026-12-27).
 */
export function inputWeight(text: string): number {
  let w = 0;
  for (let i = 0; i < text.length; i++) w += text.charCodeAt(i) < 0x80 ? 1 : 3;
  return w;
}

/** Conservative token estimate: weight/4 with a 1.3 safety factor (plan §5.2 rule 7; weight instead of chars since 2026-12-27). */
export function estimateTokens(texts: string[]): number {
  return texts.reduce((n, t) => n + Math.ceil((inputWeight(t) / 4) * 1.3), 0);
}

/** Workers AI pricing: 1,075 neurons per 1M input tokens for bge-m3. */
export function estimateNeurons(tokens: number): number {
  return Math.ceil((tokens * 1075) / 1_000_000);
}
