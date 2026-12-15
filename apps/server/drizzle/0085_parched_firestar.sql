ALTER TABLE "reviews" ADD COLUMN "gate_verdict_id" uuid;--> statement-breakpoint
ALTER TABLE "acceptance_checks" ADD COLUMN "confirmed_at" timestamp with time zone;