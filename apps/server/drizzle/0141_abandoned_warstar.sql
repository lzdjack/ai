ALTER TABLE "commitments" DROP CONSTRAINT "commitments_kind_check";--> statement-breakpoint
ALTER TABLE "commitments" ALTER COLUMN "due_at" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "commitments" ADD COLUMN "next" text NOT NULL;--> statement-breakpoint
ALTER TABLE "commitments" ADD COLUMN "said_entry_id" bigint;--> statement-breakpoint
ALTER TABLE "commitments" ADD COLUMN "status" text DEFAULT 'waiting' NOT NULL;--> statement-breakpoint
ALTER TABLE "commitments" ADD COLUMN "ended_at" timestamp with time zone;--> statement-breakpoint
CREATE INDEX "commitments_waiting_idx" ON "commitments" USING btree ("workspace_id","session_id") WHERE status = 'waiting';--> statement-breakpoint
ALTER TABLE "commitments" ADD CONSTRAINT "commitments_status_check" CHECK (status in ('waiting', 'met', 'broken', 'expired', 'cancelled'));--> statement-breakpoint
ALTER TABLE "commitments" ADD CONSTRAINT "commitments_ended_check" CHECK ((status = 'waiting') = (ended_at is null));--> statement-breakpoint
ALTER TABLE "commitments" ADD CONSTRAINT "commitments_kind_check" CHECK (kind in ('items', 'time'));