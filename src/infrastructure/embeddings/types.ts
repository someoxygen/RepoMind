/** Boundary to any embedding API. */
export type EmbeddingKind = "document" | "query";

export interface EmbeddingResult {
  vectors: number[][];
  usage: { tokens: number };
}

export interface EmbeddingProvider {
  readonly id: string;
  readonly model: string;
  readonly dimensions: number;
  /** Largest padded request (texts x longest input, in estimateTokens units); undefined = no limit. */
  readonly maxBatchTokens?: number;
  embed(texts: string[], kind: EmbeddingKind, signal?: AbortSignal): Promise<EmbeddingResult>;
}
