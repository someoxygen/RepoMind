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
 */
export const CLOUDFLARE_MAX_BATCH = 100;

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

export class EmbeddingApiError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    /** Cloudflare error codes only; never request content. */
    public readonly codes: number[] = [],
  ) {
    super(message);
    this.name = "EmbeddingApiError";
  }

  /** Daily free allocation exhausted or rate limited. 4006 is the code seen for the
   *  daily neuron limit in community reports; NOT verified in official docs. */
  get isQuota(): boolean {
    return this.status === 429 || this.codes.includes(4006);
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

/** Conservative token estimate: chars/4 with a 1.3 safety factor (plan §5.2 rule 7). */
export function estimateTokens(texts: string[]): number {
  return texts.reduce((n, t) => n + Math.ceil((t.length / 4) * 1.3), 0);
}

/** Workers AI pricing: 1,075 neurons per 1M input tokens for bge-m3. */
export function estimateNeurons(tokens: number): number {
  return Math.ceil((tokens * 1075) / 1_000_000);
}
