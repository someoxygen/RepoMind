CREATE TYPE "public"."index_stage" AS ENUM('downloading', 'parsing', 'embedding', 'analyzing');--> statement-breakpoint
CREATE TYPE "public"."job_status" AS ENUM('queued', 'running', 'done', 'failed');--> statement-breakpoint
CREATE TYPE "public"."snapshot_status" AS ENUM('queued', 'downloading', 'parsing', 'embedding', 'analyzing', 'ready', 'failed');--> statement-breakpoint
CREATE TABLE "chunks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"snapshot_id" uuid NOT NULL,
	"file_id" uuid NOT NULL,
	"symbol_name" text,
	"symbol_kind" text,
	"parent_symbol" text,
	"start_line" integer NOT NULL,
	"end_line" integer NOT NULL,
	"content" text NOT NULL,
	"content_hash" text NOT NULL,
	"embedding_input_hash" text NOT NULL,
	"search_text" text NOT NULL,
	"search_tsv" "tsvector" GENERATED ALWAYS AS (to_tsvector('simple', search_text)) STORED,
	"embedding" vector(1024)
);
--> statement-breakpoint
CREATE TABLE "demo_questions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"repository_id" uuid NOT NULL,
	"snapshot_id" uuid NOT NULL,
	"position" integer NOT NULL,
	"question" jsonb NOT NULL,
	"saved_answer" jsonb,
	"citations" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"answer_model" text,
	"answered_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "file_dependencies" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"snapshot_id" uuid NOT NULL,
	"source_file_id" uuid NOT NULL,
	"target_file_id" uuid NOT NULL,
	"import_line" integer NOT NULL,
	"specifier" text NOT NULL,
	"kind" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "files" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"snapshot_id" uuid NOT NULL,
	"path" text NOT NULL,
	"language" text,
	"content" text NOT NULL,
	"content_hash" text NOT NULL,
	"line_count" integer NOT NULL,
	"size_bytes" integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE "index_jobs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"snapshot_id" uuid NOT NULL,
	"status" "job_status" DEFAULT 'queued' NOT NULL,
	"stage" "index_stage",
	"progress" integer DEFAULT 0 NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"lease_version" bigint DEFAULT 0 NOT NULL,
	"locked_by" text,
	"locked_at" timestamp with time zone,
	"heartbeat_at" timestamp with time zone,
	"run_after" timestamp with time zone DEFAULT now() NOT NULL,
	"error_code" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "model_cooldowns" (
	"provider" text NOT NULL,
	"model" text NOT NULL,
	"until" timestamp with time zone NOT NULL,
	"reason" text NOT NULL,
	"uncoded_failures" integer DEFAULT 0 NOT NULL,
	"probe_in_flight" boolean DEFAULT false NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "model_cooldowns_provider_model_pk" PRIMARY KEY("provider","model")
);
--> statement-breakpoint
CREATE TABLE "module_files" (
	"module_id" uuid NOT NULL,
	"file_id" uuid NOT NULL,
	CONSTRAINT "module_files_module_id_file_id_pk" PRIMARY KEY("module_id","file_id")
);
--> statement-breakpoint
CREATE TABLE "modules" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"snapshot_id" uuid NOT NULL,
	"slug" text NOT NULL,
	"name" jsonb NOT NULL,
	"description" jsonb,
	"path_patterns" text[] DEFAULT '{}'::text[] NOT NULL,
	"origin" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "quota_counters" (
	"provider" text NOT NULL,
	"model" text NOT NULL,
	"scope" text NOT NULL,
	"window" text NOT NULL,
	"window_start" timestamp with time zone NOT NULL,
	"limit_requests" integer,
	"limit_tokens" integer,
	"used_requests" integer DEFAULT 0 NOT NULL,
	"used_tokens" integer DEFAULT 0 NOT NULL,
	"reserved_requests" integer DEFAULT 0 NOT NULL,
	"reserved_tokens" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "quota_counters_provider_model_scope_window_window_start_pk" PRIMARY KEY("provider","model","scope","window","window_start")
);
--> statement-breakpoint
CREATE TABLE "quota_reservations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"counter_keys" jsonb NOT NULL,
	"requests" integer NOT NULL,
	"est_tokens" integer NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"actual_tokens" integer,
	"request_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "rate_limits" (
	"key_hash" text NOT NULL,
	"scope" text NOT NULL,
	"window" text NOT NULL,
	"window_start" timestamp with time zone NOT NULL,
	"count" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "rate_limits_key_hash_scope_window_window_start_pk" PRIMARY KEY("key_hash","scope","window","window_start")
);
--> statement-breakpoint
CREATE TABLE "repositories" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner" text NOT NULL,
	"name" text NOT NULL,
	"description" text,
	"license_spdx" text,
	"default_branch" text,
	"is_demo" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "snapshots" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"repository_id" uuid NOT NULL,
	"commit_sha" text NOT NULL,
	"index_version" text NOT NULL,
	"status" "snapshot_status" DEFAULT 'queued' NOT NULL,
	"last_completed_stage" "index_stage",
	"stats" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"summary" jsonb,
	"summary_model" text,
	"error_code" text,
	"last_used_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ready_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "usage_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"request_id" text NOT NULL,
	"operation" text NOT NULL,
	"provider" text NOT NULL,
	"requested_model" text,
	"used_model" text,
	"fallback_reason" text,
	"attempt" integer DEFAULT 1 NOT NULL,
	"input_tokens" integer,
	"output_tokens" integer,
	"neurons" integer,
	"duration_ms" integer,
	"status" text NOT NULL,
	"snapshot_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "chunks" ADD CONSTRAINT "chunks_snapshot_id_snapshots_id_fk" FOREIGN KEY ("snapshot_id") REFERENCES "public"."snapshots"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chunks" ADD CONSTRAINT "chunks_file_id_files_id_fk" FOREIGN KEY ("file_id") REFERENCES "public"."files"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "demo_questions" ADD CONSTRAINT "demo_questions_repository_id_repositories_id_fk" FOREIGN KEY ("repository_id") REFERENCES "public"."repositories"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "demo_questions" ADD CONSTRAINT "demo_questions_snapshot_id_snapshots_id_fk" FOREIGN KEY ("snapshot_id") REFERENCES "public"."snapshots"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "file_dependencies" ADD CONSTRAINT "file_dependencies_snapshot_id_snapshots_id_fk" FOREIGN KEY ("snapshot_id") REFERENCES "public"."snapshots"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "file_dependencies" ADD CONSTRAINT "file_dependencies_source_file_id_files_id_fk" FOREIGN KEY ("source_file_id") REFERENCES "public"."files"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "file_dependencies" ADD CONSTRAINT "file_dependencies_target_file_id_files_id_fk" FOREIGN KEY ("target_file_id") REFERENCES "public"."files"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "files" ADD CONSTRAINT "files_snapshot_id_snapshots_id_fk" FOREIGN KEY ("snapshot_id") REFERENCES "public"."snapshots"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "index_jobs" ADD CONSTRAINT "index_jobs_snapshot_id_snapshots_id_fk" FOREIGN KEY ("snapshot_id") REFERENCES "public"."snapshots"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "module_files" ADD CONSTRAINT "module_files_module_id_modules_id_fk" FOREIGN KEY ("module_id") REFERENCES "public"."modules"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "module_files" ADD CONSTRAINT "module_files_file_id_files_id_fk" FOREIGN KEY ("file_id") REFERENCES "public"."files"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "modules" ADD CONSTRAINT "modules_snapshot_id_snapshots_id_fk" FOREIGN KEY ("snapshot_id") REFERENCES "public"."snapshots"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "snapshots" ADD CONSTRAINT "snapshots_repository_id_repositories_id_fk" FOREIGN KEY ("repository_id") REFERENCES "public"."repositories"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "usage_events" ADD CONSTRAINT "usage_events_snapshot_id_snapshots_id_fk" FOREIGN KEY ("snapshot_id") REFERENCES "public"."snapshots"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "chunks_snapshot_idx" ON "chunks" USING btree ("snapshot_id");--> statement-breakpoint
CREATE INDEX "chunks_file_idx" ON "chunks" USING btree ("file_id");--> statement-breakpoint
CREATE INDEX "chunks_search_tsv_idx" ON "chunks" USING gin ("search_tsv");--> statement-breakpoint
CREATE UNIQUE INDEX "file_deps_uq" ON "file_dependencies" USING btree ("snapshot_id","source_file_id","target_file_id","import_line");--> statement-breakpoint
CREATE UNIQUE INDEX "files_snapshot_path_uq" ON "files" USING btree ("snapshot_id","path");--> statement-breakpoint
CREATE INDEX "index_jobs_claim_idx" ON "index_jobs" USING btree ("status","run_after","created_at");--> statement-breakpoint
CREATE INDEX "index_jobs_snapshot_idx" ON "index_jobs" USING btree ("snapshot_id");--> statement-breakpoint
CREATE UNIQUE INDEX "module_files_file_uq" ON "module_files" USING btree ("file_id");--> statement-breakpoint
CREATE UNIQUE INDEX "modules_snapshot_slug_uq" ON "modules" USING btree ("snapshot_id","slug");--> statement-breakpoint
CREATE INDEX "quota_reservations_open_idx" ON "quota_reservations" USING btree ("status","expires_at");--> statement-breakpoint
CREATE UNIQUE INDEX "repositories_owner_name_uq" ON "repositories" USING btree (lower("owner"),lower("name"));--> statement-breakpoint
CREATE UNIQUE INDEX "snapshots_repo_sha_version_uq" ON "snapshots" USING btree ("repository_id","commit_sha","index_version");--> statement-breakpoint
CREATE INDEX "usage_events_created_idx" ON "usage_events" USING btree ("created_at");