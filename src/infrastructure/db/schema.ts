import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  customType,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  vector,
} from "drizzle-orm/pg-core";

/** Must match EMBEDDING_DIM; changing it requires a new index_version and re-indexing. */
export const EMBEDDING_DIMENSIONS = 1024;

export type Localized = { tr?: string; en?: string };

const tsvector = customType<{ data: string }>({ dataType: () => "tsvector" });
const createdAt = () => timestamp("created_at", { withTimezone: true }).notNull().defaultNow();

import { INDEX_STAGES, SNAPSHOT_STATUSES } from "@/contracts/snapshots";

export { INDEX_STAGES, SNAPSHOT_STATUSES };
export const JOB_STATUSES = ["queued", "running", "done", "failed"] as const;

export const snapshotStatus = pgEnum("snapshot_status", SNAPSHOT_STATUSES);
export const indexStage = pgEnum("index_stage", INDEX_STAGES);
export const jobStatus = pgEnum("job_status", JOB_STATUSES);

export type SnapshotStatus = (typeof SNAPSHOT_STATUSES)[number];
export type IndexStage = (typeof INDEX_STAGES)[number];
export type JobStatus = (typeof JOB_STATUSES)[number];

export const repositories = pgTable(
  "repositories",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    owner: text("owner").notNull(),
    name: text("name").notNull(),
    description: text("description"),
    licenseSpdx: text("license_spdx"),
    defaultBranch: text("default_branch"),
    isDemo: boolean("is_demo").notNull().default(false),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("repositories_owner_name_uq").on(sql`lower(${t.owner})`, sql`lower(${t.name})`)],
);

export const snapshots = pgTable(
  "snapshots",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    repositoryId: uuid("repository_id")
      .notNull()
      .references(() => repositories.id, { onDelete: "cascade" }),
    commitSha: text("commit_sha").notNull(),
    indexVersion: text("index_version").notNull(),
    status: snapshotStatus("status").notNull().default("queued"),
    lastCompletedStage: indexStage("last_completed_stage"),
    stats: jsonb("stats").$type<Record<string, unknown>>().notNull().default({}),
    summary: jsonb("summary").$type<Localized>(),
    summaryModel: text("summary_model"),
    /**
     * Stage 4 repo analysis (contracts/architecture.ts RepoAnalysis): deterministic
     * facts (technologies, entry points, languages) plus the validated LLM part
     * (purpose, highlights, reading order) and its run record. Null before Stage 4.
     */
    analysis: jsonb("analysis").$type<Record<string, unknown>>(),
    /** Version of the analyzing step (grouping + summary). Analysis can be re-run alone when it changes; embeddings stay. */
    analysisVersion: text("analysis_version"),
    /** Version of the path-only file classification (files.kind/doc_group/doc_lang). Updated in place; chunks and embeddings stay. */
    fileClassVersion: text("file_class_version"),
    errorCode: text("error_code"),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }).notNull().defaultNow(),
    createdAt: createdAt(),
    readyAt: timestamp("ready_at", { withTimezone: true }),
  },
  (t) => [uniqueIndex("snapshots_repo_sha_version_uq").on(t.repositoryId, t.commitSha, t.indexVersion)],
);

export const indexJobs = pgTable(
  "index_jobs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    snapshotId: uuid("snapshot_id")
      .notNull()
      .references(() => snapshots.id, { onDelete: "cascade" }),
    status: jobStatus("status").notNull().default("queued"),
    stage: indexStage("stage"),
    /** 0..100 within the current stage. */
    progress: integer("progress").notNull().default(0),
    /** Real units behind the percentage, e.g. { done: 120, total: 450, unit: "files" }. */
    progressDetail: jsonb("progress_detail").$type<{ done: number; total: number | null; unit: "bytes" | "files" | "chunks" | "modules" }>(),
    attempts: integer("attempts").notNull().default(0),
    leaseVersion: bigint("lease_version", { mode: "number" }).notNull().default(0),
    lockedBy: text("locked_by"),
    lockedAt: timestamp("locked_at", { withTimezone: true }),
    heartbeatAt: timestamp("heartbeat_at", { withTimezone: true }),
    runAfter: timestamp("run_after", { withTimezone: true }).notNull().defaultNow(),
    errorCode: text("error_code"),
    createdAt: createdAt(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("index_jobs_claim_idx").on(t.status, t.runAfter, t.createdAt),
    index("index_jobs_snapshot_idx").on(t.snapshotId),
  ],
);

export const files = pgTable(
  "files",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    snapshotId: uuid("snapshot_id")
      .notNull()
      .references(() => snapshots.id, { onDelete: "cascade" }),
    path: text("path").notNull(),
    language: text("language"),
    content: text("content").notNull(),
    contentHash: text("content_hash").notNull(),
    lineCount: integer("line_count").notNull(),
    sizeBytes: integer("size_bytes").notNull(),
    /** source | test | docs | config (Stage 3A search priority); null until classified. */
    kind: text("kind", { enum: ["source", "test", "docs", "config"] }),
    /** Docs only: translations of one page share this key; search shows one per group. */
    docGroup: text("doc_group"),
    /** Docs only: language marker found in the path (e.g. "zh"); null for the base page. */
    docLang: text("doc_lang"),
  },
  (t) => [uniqueIndex("files_snapshot_path_uq").on(t.snapshotId, t.path)],
);

export const chunks = pgTable(
  "chunks",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    snapshotId: uuid("snapshot_id")
      .notNull()
      .references(() => snapshots.id, { onDelete: "cascade" }),
    fileId: uuid("file_id")
      .notNull()
      .references(() => files.id, { onDelete: "cascade" }),
    symbolName: text("symbol_name"),
    symbolKind: text("symbol_kind"),
    parentSymbol: text("parent_symbol"),
    /** 1-based, inclusive. */
    startLine: integer("start_line").notNull(),
    endLine: integer("end_line").notNull(),
    content: text("content").notNull(),
    contentHash: text("content_hash").notNull(),
    embeddingInputHash: text("embedding_input_hash").notNull(),
    searchText: text("search_text").notNull(),
    searchTsv: tsvector("search_tsv").generatedAlwaysAs(sql`to_tsvector('simple', search_text)`),
    embedding: vector("embedding", { dimensions: EMBEDDING_DIMENSIONS }),
  },
  (t) => [
    index("chunks_snapshot_idx").on(t.snapshotId),
    index("chunks_file_idx").on(t.fileId),
    index("chunks_search_tsv_idx").using("gin", t.searchTsv),
    // Embedding cache: reuse vectors for the same input across snapshots (spec §5.8).
    index("chunks_embedding_input_hash_idx").on(t.embeddingInputHash).where(sql`embedding IS NOT NULL`),
  ],
);

export const fileDependencies = pgTable(
  "file_dependencies",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    snapshotId: uuid("snapshot_id")
      .notNull()
      .references(() => snapshots.id, { onDelete: "cascade" }),
    sourceFileId: uuid("source_file_id")
      .notNull()
      .references(() => files.id, { onDelete: "cascade" }),
    targetFileId: uuid("target_file_id")
      .notNull()
      .references(() => files.id, { onDelete: "cascade" }),
    importLine: integer("import_line").notNull(),
    specifier: text("specifier").notNull(),
    kind: text("kind").notNull(),
    /**
     * Stage 4: the import exists only for types (TS `import type` / `export type`,
     * Python imports under `if TYPE_CHECKING:`). Set by the analyzing step from
     * the stored file text; no re-parse, no re-embedding.
     */
    typeOnly: boolean("type_only").notNull().default(false),
  },
  (t) => [uniqueIndex("file_deps_uq").on(t.snapshotId, t.sourceFileId, t.targetFileId, t.importLine)],
);

export const modules = pgTable(
  "modules",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    snapshotId: uuid("snapshot_id")
      .notNull()
      .references(() => snapshots.id, { onDelete: "cascade" }),
    slug: text("slug").notNull(),
    name: jsonb("name").$type<Localized>().notNull(),
    description: jsonb("description").$type<Localized>(),
    pathPatterns: text("path_patterns").array().notNull().default(sql`'{}'::text[]`),
    origin: text("origin", { enum: ["folder", "llm_adjusted"] }).notNull(),
    /** "tests" for the test-files module (hidden by default in the diagram), "other" for the merge bucket, else "code". */
    kind: text("kind", { enum: ["code", "tests", "other"] }).notNull().default("code"),
  },
  (t) => [uniqueIndex("modules_snapshot_slug_uq").on(t.snapshotId, t.slug)],
);

export const moduleFiles = pgTable(
  "module_files",
  {
    moduleId: uuid("module_id")
      .notNull()
      .references(() => modules.id, { onDelete: "cascade" }),
    fileId: uuid("file_id")
      .notNull()
      .references(() => files.id, { onDelete: "cascade" }),
  },
  (t) => [primaryKey({ columns: [t.moduleId, t.fileId] }), uniqueIndex("module_files_file_uq").on(t.fileId)],
);

export const demoQuestions = pgTable("demo_questions", {
  id: uuid("id").primaryKey().defaultRandom(),
  repositoryId: uuid("repository_id")
    .notNull()
    .references(() => repositories.id, { onDelete: "cascade" }),
  snapshotId: uuid("snapshot_id")
    .notNull()
    .references(() => snapshots.id, { onDelete: "cascade" }),
  position: integer("position").notNull(),
  question: jsonb("question").$type<Localized>().notNull(),
  savedAnswer: jsonb("saved_answer").$type<Localized>(),
  citations: jsonb("citations").$type<unknown[]>().notNull().default([]),
  answerModel: text("answer_model"),
  /** model: the stored text is model output (answerModel); reviewed: prepared by hand from the cited code and reviewed (Stage 5). */
  answerOrigin: text("answer_origin").$type<"model" | "reviewed">().notNull().default("model"),
  answeredAt: timestamp("answered_at", { withTimezone: true }),
});

/**
 * Query embedding cache (Stage 3A): the same question text is embedded once
 * per provider model. Keyed by a SHA-256 of model + text; the text itself is
 * not stored (privacy rule: no question text at rest).
 */
export const queryEmbeddings = pgTable("query_embeddings", {
  key: text("key").primaryKey(),
  model: text("model").notNull(),
  embedding: vector("embedding", { dimensions: EMBEDDING_DIMENSIONS }).notNull(),
  hits: integer("hits").notNull().default(0),
  createdAt: createdAt(),
  lastUsedAt: timestamp("last_used_at", { withTimezone: true }).notNull().defaultNow(),
});

/** No question text, code or IP here (privacy rule). */
export const usageEvents = pgTable(
  "usage_events",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    requestId: text("request_id").notNull(),
    operation: text("operation").notNull(),
    provider: text("provider").notNull(),
    requestedModel: text("requested_model"),
    usedModel: text("used_model"),
    fallbackReason: text("fallback_reason"),
    attempt: integer("attempt").notNull().default(1),
    inputTokens: integer("input_tokens"),
    outputTokens: integer("output_tokens"),
    neurons: integer("neurons"),
    durationMs: integer("duration_ms"),
    status: text("status").notNull(),
    snapshotId: uuid("snapshot_id").references(() => snapshots.id, { onDelete: "set null" }),
    createdAt: createdAt(),
  },
  (t) => [index("usage_events_created_idx").on(t.createdAt)],
);

export const rateLimits = pgTable(
  "rate_limits",
  {
    keyHash: text("key_hash").notNull(),
    scope: text("scope", { enum: ["ask", "repo_submit", "index"] }).notNull(),
    window: text("window", { enum: ["minute", "day"] }).notNull(),
    windowStart: timestamp("window_start", { withTimezone: true }).notNull(),
    count: integer("count").notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.keyHash, t.scope, t.window, t.windowStart] })],
);

export const quotaCounters = pgTable(
  "quota_counters",
  {
    provider: text("provider").notNull(),
    model: text("model").notNull(),
    /** 'model' | 'task:<name>' | 'ip:<hash>' | 'ip_model:<hash>:<model>' */
    scope: text("scope").notNull(),
    window: text("window", { enum: ["minute", "day"] }).notNull(),
    windowStart: timestamp("window_start", { withTimezone: true }).notNull(),
    limitRequests: integer("limit_requests"),
    limitTokens: integer("limit_tokens"),
    usedRequests: integer("used_requests").notNull().default(0),
    usedTokens: integer("used_tokens").notNull().default(0),
    reservedRequests: integer("reserved_requests").notNull().default(0),
    reservedTokens: integer("reserved_tokens").notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.provider, t.model, t.scope, t.window, t.windowStart] })],
);

export const quotaReservations = pgTable(
  "quota_reservations",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    counterKeys: jsonb("counter_keys").$type<unknown[]>().notNull(),
    requests: integer("requests").notNull(),
    estTokens: integer("est_tokens").notNull(),
    status: text("status", { enum: ["open", "committed", "expired", "released"] }).notNull().default("open"),
    actualTokens: integer("actual_tokens"),
    requestId: text("request_id").notNull(),
    createdAt: createdAt(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  },
  (t) => [index("quota_reservations_open_idx").on(t.status, t.expiresAt)],
);

export const modelCooldowns = pgTable(
  "model_cooldowns",
  {
    provider: text("provider").notNull(),
    model: text("model").notNull(),
    until: timestamp("until", { withTimezone: true }).notNull(),
    reason: text("reason").notNull(),
    /** Consecutive code-less 429s (probe rule, plan §4.1). */
    uncodedFailures: integer("uncoded_failures").notNull().default(0),
    probeInFlight: boolean("probe_in_flight").notNull().default(false),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.provider, t.model] })],
);
