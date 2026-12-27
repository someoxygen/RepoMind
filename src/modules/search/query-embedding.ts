import { createHash } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { type Database, queryEmbeddings, usageEvents } from "@/infrastructure/db";
import { type EmbeddingProvider, estimateNeurons, estimateTokens } from "@/infrastructure/embeddings";
import { type CounterKey, commitQuota, reserveQuota, utcDayStart } from "@/modules/usage";

export interface QueryEmbeddingDeps {
  db: Database;
  embeddings: EmbeddingProvider;
  /** Daily neuron limit for the real provider; null = no reservation (fake). */
  neuronsPerDay: number | null;
  requestId?: string;
}

export interface QueryEmbedding {
  vector: number[];
  cached: boolean;
  ms: number;
}

/** Cache key: provider, model, dimensions and the exact text. The text itself is not stored. */
export function queryEmbeddingKey(embeddings: Pick<EmbeddingProvider, "id" | "model" | "dimensions">, text: string): string {
  return createHash("sha256").update(`${embeddings.id}\n${embeddings.model}\n${embeddings.dimensions}\n${text}`).digest("hex");
}

export class QueryQuotaError extends Error {
  constructor() {
    super("embedding quota exhausted");
    this.name = "QueryQuotaError";
  }
}

/**
 * Embeds a search query once per (model, text) and reuses the stored vector
 * afterwards (Stage 3A). Real calls reserve neurons first and record a
 * usage event without the text. The fake provider (CI) goes through the
 * same path, so tests exercise the cache without any network.
 */
export async function embedQuery(deps: QueryEmbeddingDeps, text: string, signal?: AbortSignal): Promise<QueryEmbedding> {
  const started = performance.now();
  const key = queryEmbeddingKey(deps.embeddings, text);
  const [hit] = await deps.db
    .update(queryEmbeddings)
    .set({ hits: sql`${queryEmbeddings.hits} + 1`, lastUsedAt: sql`now()` })
    .where(eq(queryEmbeddings.key, key))
    .returning({ embedding: queryEmbeddings.embedding });
  if (hit) return { vector: hit.embedding, cached: true, ms: performance.now() - started };

  const tokens = estimateTokens([text]);
  const neurons = estimateNeurons(tokens);
  let reservation: string | null = null;
  if (deps.neuronsPerDay !== null) {
    const counter: CounterKey = { provider: deps.embeddings.id, model: deps.embeddings.model, scope: "model", window: "day", windowStart: utcDayStart(), limitRequests: null, limitTokens: deps.neuronsPerDay };
    reservation = await reserveQuota(deps.db, { keys: [counter], requests: 1, tokens: neurons, requestId: deps.requestId ?? "search" });
    if (!reservation) throw new QueryQuotaError();
  }
  const t0 = performance.now();
  let status = "ok";
  try {
    const { vectors } = await deps.embeddings.embed([text], "query", signal);
    // Return the vector as stored (pgvector keeps float4), so the first and every later call agree exactly.
    const [stored] = await deps.db
      .insert(queryEmbeddings)
      .values({ key, model: `${deps.embeddings.id}:${deps.embeddings.model}`, embedding: vectors[0]! })
      .onConflictDoUpdate({ target: queryEmbeddings.key, set: { lastUsedAt: sql`now()` } })
      .returning({ embedding: queryEmbeddings.embedding });
    return { vector: stored!.embedding, cached: false, ms: performance.now() - started };
  } catch (error) {
    status = "error";
    throw error;
  } finally {
    if (reservation) await commitQuota(deps.db, reservation);
    if (deps.embeddings.id !== "fake") {
      await deps.db.insert(usageEvents).values({ requestId: deps.requestId ?? "search", operation: "embed_query", provider: deps.embeddings.id, requestedModel: deps.embeddings.model, usedModel: deps.embeddings.model, inputTokens: tokens, neurons, durationMs: Math.round(performance.now() - t0), status });
    }
  }
}
