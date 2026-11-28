ALTER TABLE "tickets" ADD COLUMN "trigger_id" uuid;--> statement-breakpoint
ALTER TABLE "tickets" ADD COLUMN "reopen_seq" integer DEFAULT 0 NOT NULL;