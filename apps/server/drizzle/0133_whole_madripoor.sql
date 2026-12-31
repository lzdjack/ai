CREATE TABLE "ai_usage" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"user_id" uuid,
	"access_key_id" uuid,
	"source" text NOT NULL,
	"actions" text[] DEFAULT '{}'::text[] NOT NULL,
	"model" text NOT NULL,
	"input" bigint NOT NULL,
	"cache_read" bigint NOT NULL,
	"output" bigint NOT NULL,
	"rev" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "ai_usage_ws_id_key" UNIQUE("workspace_id","id"),
	CONSTRAINT "ai_usage_source_check" CHECK (source in ('talk', 'task', 'routine', 'triage', 'find', 'review', 'learn'))
);
--> statement-breakpoint
ALTER TABLE "ticket_requests" DROP CONSTRAINT "ticket_requests_reason_check";--> statement-breakpoint
ALTER TABLE "triage_results" DROP CONSTRAINT "triage_results_error_check";--> statement-breakpoint
ALTER TABLE "ai_durable_sessions" ADD COLUMN "queue" text DEFAULT 'talk' NOT NULL;--> statement-breakpoint
ALTER TABLE "ai_durable_sessions" ADD COLUMN "claimed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "ai_durable_sessions" ADD COLUMN "held_ms" bigint;--> statement-breakpoint
ALTER TABLE "ai_usage" ADD CONSTRAINT "ai_usage_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_usage" ADD CONSTRAINT "ai_usage_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_usage" ADD CONSTRAINT "ai_usage_access_key_fk" FOREIGN KEY ("workspace_id","access_key_id") REFERENCES "public"."access_keys"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ai_usage_day_idx" ON "ai_usage" USING btree ("workspace_id","created_at");--> statement-breakpoint
CREATE INDEX "ai_usage_person_idx" ON "ai_usage" USING btree ("workspace_id","user_id","created_at");--> statement-breakpoint
CREATE INDEX "ai_durable_sessions_held_idx" ON "ai_durable_sessions" USING btree ("queue","workspace_id") WHERE lease_owner is not null;--> statement-breakpoint
CREATE INDEX "ai_durable_sessions_claimed_idx" ON "ai_durable_sessions" USING btree ("queue","workspace_id","claimed_at");--> statement-breakpoint
ALTER TABLE "ticket_requests" ADD CONSTRAINT "ticket_requests_reason_check" CHECK (reason in ('not_found', 'handed_over', 'not_connected', 'no_model', 'quota', 'used_up', 'failed', 'field_unmatched', 'skipped_transient'));--> statement-breakpoint
ALTER TABLE "ai_durable_sessions" ADD CONSTRAINT "ai_durable_sessions_queue_check" CHECK (queue in ('talk', 'work'));--> statement-breakpoint
ALTER TABLE "triage_results" ADD CONSTRAINT "triage_results_error_check" CHECK (error_code in ('model_unavailable', 'no_credit', 'timeout', 'invalid_output', 'over_limit', 'used_up', 'internal'));