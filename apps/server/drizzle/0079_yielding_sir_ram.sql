ALTER TABLE "ai_egress_events" DROP CONSTRAINT "ai_egress_events_outcome_check";--> statement-breakpoint
ALTER TABLE "ai_egress_events" ADD COLUMN "upload_bytes" bigint;--> statement-breakpoint
ALTER TABLE "workspace_modules" ADD COLUMN "deploy_hosts" text[] DEFAULT '{}'::text[] NOT NULL;--> statement-breakpoint
ALTER TABLE "ai_egress_events" ADD CONSTRAINT "ai_egress_events_outcome_check" CHECK (outcome in ('secret', 'blocked', 'code_host_write'));