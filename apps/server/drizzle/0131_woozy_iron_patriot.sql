DROP INDEX "ai_approvals_pending_key";--> statement-breakpoint
ALTER TABLE "ai_approvals" ADD COLUMN "batch_id" uuid;--> statement-breakpoint
ALTER TABLE "ai_approvals" ADD COLUMN "batch_no" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "ai_approvals" ADD COLUMN "total" integer;--> statement-breakpoint
CREATE INDEX "ai_approvals_batch_idx" ON "ai_approvals" USING btree ("batch_id");--> statement-breakpoint
ALTER TABLE "ai_approvals" ADD CONSTRAINT "ai_approvals_call_key" UNIQUE("durable_session_id","call_key");