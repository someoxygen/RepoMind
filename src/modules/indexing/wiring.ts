import type { Env } from "@/infrastructure/config";
import { eq, sql } from "drizzle-orm";
import { type Database, snapshots } from "@/infrastructure/db";
import type { EmbeddingProvider } from "@/infrastructure/embeddings";
import type { RepositorySource } from "@/infrastructure/github";
import type { Logger } from "@/infrastructure/logger";
import { indexVersion } from "./index-version";
import type { StageDeps } from "./stages";

/** Builds stage dependencies from validated config (worker and scripts). */
export function stageDepsFromEnv(env: Env, db: Database, embeddings: EmbeddingProvider, repositories: RepositorySource, log: Logger): StageDeps {
  return {
    db,
    embeddings,
    repositories,
    log,
    indexVersion: indexVersion(embeddings),
    embeddingBatchSize: env.EMBEDDING_BATCH_SIZE,
    neuronsPerDay: embeddings.id === "fake" ? null : env.QUOTA_CF_NEURONS_PER_DAY,
    limits: {
      maxArchiveBytes: env.INDEX_MAX_ARCHIVE_BYTES,
      maxUnpackedBytes: env.INDEX_MAX_UNPACKED_BYTES,
      maxFiles: env.INDEX_MAX_FILES,
      maxFileBytes: env.INDEX_MAX_FILE_BYTES,
      maxStoredTextBytes: env.INDEX_MAX_STORED_TEXT_BYTES,
    },
  };
}

/**
 * Snapshots labelled `stats.fake = true` (the Stage 1 smoke job, `pnpm job:fake`)
 * run the timed placeholder stages; every other snapshot runs the real pipeline.
 */
export async function isFakeSnapshot(db: Database, snapshotId: string): Promise<boolean> {
  const [row] = await db.select({ fake: sql<boolean>`coalesce((${snapshots.stats} ->> 'fake')::boolean, false)` }).from(snapshots).where(eq(snapshots.id, snapshotId));
  return row?.fake ?? false;
}
