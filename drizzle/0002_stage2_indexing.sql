ALTER TABLE "index_jobs" ADD COLUMN "progress_detail" jsonb;--> statement-breakpoint
ALTER TABLE "snapshots" ADD COLUMN "analysis_version" text;--> statement-breakpoint
CREATE INDEX "chunks_embedding_input_hash_idx" ON "chunks" USING btree ("embedding_input_hash") WHERE embedding IS NOT NULL;