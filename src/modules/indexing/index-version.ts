export const CHUNKER_VERSION = "chunker-v1";

/** Encodes everything that makes vectors incomparable (plan §6). */
export function indexVersion(embedding: { id: string; model: string; dimensions: number }): string {
  return ["v1", `${embedding.id}:${embedding.model}`, String(embedding.dimensions), CHUNKER_VERSION].join("|");
}
