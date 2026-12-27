ALTER TABLE "file_dependencies" ADD COLUMN "type_only" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "modules" ADD COLUMN "kind" text DEFAULT 'code' NOT NULL;--> statement-breakpoint
ALTER TABLE "snapshots" ADD COLUMN "analysis" jsonb;