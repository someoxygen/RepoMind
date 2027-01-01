import { z } from "zod";

/** Shared by the route handler (output) and the client (parsing the response). */
export const SNAPSHOT_STATUSES = ["queued", "downloading", "parsing", "embedding", "analyzing", "ready", "failed"] as const;
export const INDEX_STAGES = ["downloading", "parsing", "embedding", "analyzing"] as const;

/** Mirrors the indexer's skip reasons (src/modules/indexing/filter.ts); a unit test keeps them in sync. */
export const SKIP_REASON_KEYS = [
  "dependency_dir", "build_output", "vcs_dir", "lock_file", "minified", "binary", "generated", "secret",
  "too_large", "empty", "non_utf8", "asset", "symlink", "hardlink", "special", "unsafe_path",
] as const;

/** Mirrors CHUNK_SKIP_REASONS (src/modules/indexing/parsing/fit-input.ts); a unit test keeps them in sync. */
export const CHUNK_SKIP_REASON_KEYS = ["line_too_long", "provider_rejected"] as const;

/** Error codes shown to users (translated); anything else is shown as UNKNOWN. */
export const INDEX_ERROR_CODES = [
  "ARCHIVE_TOO_LARGE", "UNPACKED_TOO_LARGE", "TOO_MANY_FILES", "TEXT_TOO_LARGE", "ARCHIVE_INVALID", "REPO_NOT_FOUND",
  "EMBEDDING_INPUT_TOO_LONG", "EMBEDDING_DIMENSION_MISMATCH", "MAX_ATTEMPTS", "SNAPSHOT_MISSING", "STAGE_FAILED", "EMBEDDING_QUOTA", "UNKNOWN",
] as const;

const count = z.number().int().nonnegative();

/** The public subset of snapshots.stats (no content, paths only). */
export const snapshotStatsView = z.object({
  files: count.optional(),
  chunks: count.optional(),
  archiveBytes: count.optional(),
  storedTextBytes: count.optional(),
  skipped: z.partialRecord(z.enum(SKIP_REASON_KEYS), count).optional(),
  skippedExamples: z.partialRecord(z.enum(SKIP_REASON_KEYS), z.array(z.string()).max(5)).optional(),
  imports: z.object({ local: count, unresolved: count, external: count, unresolvedLocalRate: z.number().min(0).max(1) }).optional(),
  modules: count.optional(),
  /** Chunks split at line boundaries to fit the embedding input limit. */
  splitChunks: count.optional(),
  /** Pieces left out of the index (each one line range); the job still finishes. */
  skippedChunks: z.partialRecord(z.enum(CHUNK_SKIP_REASON_KEYS), count).optional(),
  skippedChunkExamples: z.partialRecord(z.enum(CHUNK_SKIP_REASON_KEYS), z.array(z.string()).max(5)).optional(),
  embedding: z.object({ embedded: count, cached: count }).optional(),
  durationsMs: z.partialRecord(z.enum(INDEX_STAGES), count).optional(),
});
export type SnapshotStatsView = z.infer<typeof snapshotStatsView>;

export const snapshotIdParam = z.object({ id: z.uuid() });

export const snapshotStatusResponse = z.object({
  id: z.uuid(),
  repository: z.object({ owner: z.string(), name: z.string(), isDemo: z.boolean() }),
  commitSha: z.string(),
  status: z.enum(SNAPSHOT_STATUSES),
  lastCompletedStage: z.enum(INDEX_STAGES).nullable(),
  errorCode: z.string().nullable(),
  isFake: z.boolean(),
  createdAt: z.iso.datetime(),
  readyAt: z.iso.datetime().nullable(),
  job: z
    .object({
      status: z.enum(["queued", "running", "done", "failed"]),
      stage: z.enum(INDEX_STAGES).nullable(),
      progress: z.number().int().min(0).max(100),
      progressDetail: z.object({ done: count, total: count.nullable(), unit: z.enum(["bytes", "files", "chunks", "modules"]) }).nullable(),
      attempts: z.number().int().nonnegative(),
      errorCode: z.string().nullable(),
      /** When a queued job may run next (retry backoff or quota reset). */
      runAfter: z.iso.datetime(),
    })
    .nullable(),
  stats: snapshotStatsView,
});
export type SnapshotStatusResponse = z.infer<typeof snapshotStatusResponse>;

/** Liveness only: never touches the database, so a health probe never wakes Neon (Stage 6). */
export const healthResponse = z.object({
  status: z.literal("ok"),
  profile: z.enum(["fake", "free", "paid"]),
});
export type HealthResponse = z.infer<typeof healthResponse>;

export const submitRepositoryRequest = z.object({ url: z.string().min(1).max(300) });
export const submitRepositoryResponse = z.object({ snapshotId: z.uuid(), reused: z.boolean() });
export type SubmitRepositoryResponse = z.infer<typeof submitRepositoryResponse>;
