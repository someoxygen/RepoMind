CREATE TABLE "query_embeddings" (
	"key" text PRIMARY KEY NOT NULL,
	"model" text NOT NULL,
	"embedding" vector(1024) NOT NULL,
	"hits" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_used_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "files" ADD COLUMN "kind" text;--> statement-breakpoint
ALTER TABLE "files" ADD COLUMN "doc_group" text;--> statement-breakpoint
ALTER TABLE "files" ADD COLUMN "doc_lang" text;--> statement-breakpoint
ALTER TABLE "snapshots" ADD COLUMN "file_class_version" text;