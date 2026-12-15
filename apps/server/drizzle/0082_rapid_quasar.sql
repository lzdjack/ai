ALTER TABLE "evidence_items" ADD COLUMN "kind" text NOT NULL;--> statement-breakpoint
ALTER TABLE "evidence_items" ADD COLUMN "repo" text;--> statement-breakpoint
ALTER TABLE "evidence_items" ADD COLUMN "ok" boolean NOT NULL;