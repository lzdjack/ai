ALTER TABLE "ai_environments" DROP CONSTRAINT "ai_environments_state_check";--> statement-breakpoint
ALTER TABLE "ai_environments" ADD COLUMN "queued_at" timestamp with time zone;--> statement-breakpoint
CREATE UNIQUE INDEX "ai_env_leases_holder_key" ON "ai_env_leases" USING btree ("workspace_id","env_id","holder_kind","holder_id");--> statement-breakpoint
ALTER TABLE "ai_environments" ADD CONSTRAINT "ai_environments_state_check" CHECK (state in ('queued', 'starting', 'online', 'offline', 'suspended', 'removed'));