import { createHash } from "node:crypto";
import { EmbeddingApiError, estimateTokens } from "./cloudflare";
import type { EmbeddingKind, EmbeddingProvider, EmbeddingResult } from "./types";

/**
 * Deterministic, network-free embeddings (APP_PROFILE=fake).
 * Same text -> same unit vector. Not semantically meaningful.
 */
export class FakeEmbeddingProvider implements EmbeddingProvider {
  readonly id = "fake";
  readonly model = "fake-hash-embedding";

  readonly maxBatchTokens?: number;

  /**
   * Test hooks that mimic bge-m3 on Cloudflare: rejectAbove refuses longer inputs
   * ("sequence too long"); maxBatchTokens refuses requests whose padded estimate
   * (texts x longest) is over the budget ("max context reached").
   */
  constructor(
    readonly dimensions: number,
    private readonly options: { rejectAbove?: number; maxBatchTokens?: number } = {},
  ) {
    this.maxBatchTokens = options.maxBatchTokens;
  }

  async embed(texts: string[], _kind: EmbeddingKind): Promise<EmbeddingResult> {
    const limit = this.options.rejectAbove;
    if (limit !== undefined && texts.some((t) => t.length > limit)) {
      throw new EmbeddingApiError("embedding request failed (HTTP 400, codes 8007, input too long)", 400, [8007], "input_too_long");
    }
    const budget = this.options.maxBatchTokens;
    if (budget !== undefined && texts.length * Math.max(...texts.map((t) => estimateTokens([t]))) > budget) {
      throw new EmbeddingApiError("embedding request failed (HTTP 400, codes 8007, batch too large)", 400, [8007], "batch_too_large");
    }
    const vectors = texts.map((text) => this.vectorFor(text));
    const tokens = texts.reduce((n, t) => n + Math.ceil(t.length / 4), 0);
    return { vectors, usage: { tokens } };
  }

  private vectorFor(text: string): number[] {
    const out = new Array<number>(this.dimensions);
    let block = createHash("sha256").update(text).digest();
    let offset = 0;
    for (let i = 0; i < this.dimensions; i++) {
      if (offset + 2 > block.length) {
        block = createHash("sha256").update(block).digest();
        offset = 0;
      }
      out[i] = block.readUInt16BE(offset) / 65535 - 0.5;
      offset += 2;
    }
    const norm = Math.hypot(...out) || 1;
    return out.map((v) => v / norm);
  }
}
