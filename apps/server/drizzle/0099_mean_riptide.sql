CREATE TABLE "info_requests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"ticket_id" uuid NOT NULL,
	"triage_result_id" uuid NOT NULL,
	"keys" text[] NOT NULL,
	"channel" text NOT NULL,
	"status" text NOT NULL,
	"body" text DEFAULT '' NOT NULL,
	"confirmed_by" uuid,
	"sent_at" timestamp with time zone,
	"external_comment_id" text,
	"answer" jsonb,
	"answered_at" timestamp with time zone,
	"rev" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "info_requests_ws_id_key" UNIQUE("workspace_id","id"),
	CONSTRAINT "info_requests_channel_check" CHECK (channel in ('source_comment', 'in_app')),
	CONSTRAINT "info_requests_status_check" CHECK (status in ('pending_confirm', 'sent', 'failed', 'answered', 'unsupported', 'cancelled')),
	CONSTRAINT "info_requests_keys_check" CHECK (cardinality(keys) >= 1)
);
--> statement-breakpoint
CREATE TABLE "triage_decisions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"triage_result_id" uuid NOT NULL,
	"ticket_id" uuid NOT NULL,
	"key" text NOT NULL,
	"action" text NOT NULL,
	"value" jsonb,
	"previous" jsonb,
	"by_user" uuid,
	"rev" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "triage_decisions_ws_id_key" UNIQUE("workspace_id","id"),
	CONSTRAINT "triage_decisions_key_check" CHECK (key in ('project', 'kind', 'severity', 'assignee', 'labels')),
	CONSTRAINT "triage_decisions_action_check" CHECK (action in ('applied_auto', 'adopted', 'changed', 'undone'))
);
--> statement-breakpoint
CREATE TABLE "triage_results" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"ticket_id" uuid NOT NULL,
	"run_no" integer NOT NULL,
	"trigger" text NOT NULL,
	"requested_by" uuid,
	"note" text,
	"status" text DEFAULT 'queued' NOT NULL,
	"session_id" uuid,
	"turn_id" bigint,
	"card" jsonb,
	"suggestions" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"missing_keys" text[] DEFAULT '{}'::text[] NOT NULL,
	"skill_id" uuid,
	"skill_version" integer,
	"model" text,
	"error_code" text,
	"error_detail" text,
	"queued_at" timestamp with time zone DEFAULT now() NOT NULL,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	"usage" jsonb,
	"rev" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "triage_results_ws_id_key" UNIQUE("workspace_id","id"),
	CONSTRAINT "triage_results_ticket_run_key" UNIQUE("ticket_id","run_no"),
	CONSTRAINT "triage_results_trigger_check" CHECK (trigger in ('created', 'retriage', 'reply')),
	CONSTRAINT "triage_results_status_check" CHECK (status in ('queued', 'running', 'done', 'failed', 'skipped')),
	CONSTRAINT "triage_results_error_check" CHECK (error_code in ('model_unavailable', 'timeout', 'invalid_output', 'over_limit', 'internal')),
	CONSTRAINT "triage_results_run_no_check" CHECK (run_no >= 1)
);
--> statement-breakpoint
CREATE TABLE "triage_rules" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"text" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"proposed_by" uuid NOT NULL,
	"from_ticket_id" uuid,
	"decided_by" uuid,
	"decided_at" timestamp with time zone,
	"reject_reason" text,
	"used_count" integer DEFAULT 0 NOT NULL,
	"rev" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "triage_rules_ws_id_key" UNIQUE("workspace_id","id"),
	CONSTRAINT "triage_rules_status_check" CHECK (status in ('pending', 'active', 'rejected', 'disabled')),
	CONSTRAINT "triage_rules_used_count_check" CHECK (used_count >= 0)
);
--> statement-breakpoint
ALTER TABLE "ticket_assignees" DROP CONSTRAINT "ticket_assignees_source_check";--> statement-breakpoint
ALTER TABLE "identity_issues" DROP CONSTRAINT "identity_issues_resolution_check";--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "no_owner_policy" text DEFAULT 'wait' NOT NULL;--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "fallback_owner_user_id" uuid;--> statement-breakpoint
ALTER TABLE "tickets" ADD COLUMN "labels" text[] DEFAULT '{}'::text[] NOT NULL;--> statement-breakpoint
ALTER TABLE "info_requests" ADD CONSTRAINT "info_requests_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "info_requests" ADD CONSTRAINT "info_requests_confirmed_by_users_id_fk" FOREIGN KEY ("confirmed_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "info_requests" ADD CONSTRAINT "info_requests_ticket_fk" FOREIGN KEY ("workspace_id","ticket_id") REFERENCES "public"."tickets"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "info_requests" ADD CONSTRAINT "info_requests_result_fk" FOREIGN KEY ("workspace_id","triage_result_id") REFERENCES "public"."triage_results"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "triage_decisions" ADD CONSTRAINT "triage_decisions_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "triage_decisions" ADD CONSTRAINT "triage_decisions_by_user_users_id_fk" FOREIGN KEY ("by_user") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "triage_decisions" ADD CONSTRAINT "triage_decisions_result_fk" FOREIGN KEY ("workspace_id","triage_result_id") REFERENCES "public"."triage_results"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "triage_decisions" ADD CONSTRAINT "triage_decisions_ticket_fk" FOREIGN KEY ("workspace_id","ticket_id") REFERENCES "public"."tickets"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "triage_results" ADD CONSTRAINT "triage_results_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "triage_results" ADD CONSTRAINT "triage_results_requested_by_users_id_fk" FOREIGN KEY ("requested_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "triage_results" ADD CONSTRAINT "triage_results_ticket_fk" FOREIGN KEY ("workspace_id","ticket_id") REFERENCES "public"."tickets"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "triage_results" ADD CONSTRAINT "triage_results_session_fk" FOREIGN KEY ("workspace_id","session_id") REFERENCES "public"."ai_sessions"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "triage_results" ADD CONSTRAINT "triage_results_skill_fk" FOREIGN KEY ("workspace_id","skill_id") REFERENCES "public"."skills"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "triage_rules" ADD CONSTRAINT "triage_rules_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "triage_rules" ADD CONSTRAINT "triage_rules_proposed_by_users_id_fk" FOREIGN KEY ("proposed_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "triage_rules" ADD CONSTRAINT "triage_rules_decided_by_users_id_fk" FOREIGN KEY ("decided_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "triage_rules" ADD CONSTRAINT "triage_rules_ticket_fk" FOREIGN KEY ("workspace_id","from_ticket_id") REFERENCES "public"."tickets"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "info_requests_ticket_idx" ON "info_requests" USING btree ("ticket_id","created_at");--> statement-breakpoint
CREATE INDEX "info_requests_ws_created_idx" ON "info_requests" USING btree ("workspace_id","created_at");--> statement-breakpoint
CREATE INDEX "triage_decisions_result_idx" ON "triage_decisions" USING btree ("triage_result_id","created_at");--> statement-breakpoint
CREATE INDEX "triage_decisions_ticket_key_idx" ON "triage_decisions" USING btree ("ticket_id","key","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "triage_results_active_key" ON "triage_results" USING btree ("ticket_id") WHERE status in ('queued', 'running') and deleted_at is null;--> statement-breakpoint
CREATE INDEX "triage_results_ws_started_idx" ON "triage_results" USING btree ("workspace_id","started_at");--> statement-breakpoint
CREATE INDEX "triage_results_ws_created_idx" ON "triage_results" USING btree ("workspace_id","created_at");--> statement-breakpoint
CREATE INDEX "triage_rules_ws_status_idx" ON "triage_rules" USING btree ("workspace_id","status","created_at");--> statement-breakpoint
CREATE INDEX "triage_rules_proposer_pending_idx" ON "triage_rules" USING btree ("workspace_id","proposed_by") WHERE status = 'pending' and deleted_at is null;--> statement-breakpoint
ALTER TABLE "projects" ADD CONSTRAINT "projects_fallback_owner_user_id_users_id_fk" FOREIGN KEY ("fallback_owner_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "projects" ADD CONSTRAINT "projects_no_owner_policy_check" CHECK (no_owner_policy in ('wait', 'fallback'));--> statement-breakpoint
ALTER TABLE "projects" ADD CONSTRAINT "projects_fallback_owner_check" CHECK (no_owner_policy <> 'fallback' or fallback_owner_user_id is not null);--> statement-breakpoint
ALTER TABLE "rounds" ADD CONSTRAINT "rounds_queue_reason_check" CHECK (queue_reason in ('waiting_onboard', 'waiting_runner', 'waiting_triage', 'waiting_owner'));--> statement-breakpoint
ALTER TABLE "ticket_assignees" ADD CONSTRAINT "ticket_assignees_source_check" CHECK (source in ('auto', 'manual', 'temp_override', 'triage'));--> statement-breakpoint
ALTER TABLE "tickets" ADD CONSTRAINT "tickets_kind_check" CHECK (kind in ('bug', 'requirement'));--> statement-breakpoint
ALTER TABLE "identity_issues" ADD CONSTRAINT "identity_issues_resolution_check" CHECK (resolution in ('identity', 'temp_override', 'triage', 'cancelled'));--> statement-breakpoint
DO $$
DECLARE
  ws record;
BEGIN
  FOR ws IN SELECT id FROM "workspaces" LOOP
    PERFORM set_config('app.current_workspace_id', ws.id::text, true);
    INSERT INTO "ai_agent_profiles" ("workspace_id", "kind", "display_name", "settings", "status")
    VALUES (ws.id, 'team', '', '{}'::jsonb, 'active')
    ON CONFLICT ("workspace_id") WHERE (kind = 'team') DO NOTHING;
  END LOOP;
  PERFORM set_config('app.current_workspace_id', '', true);
END $$;
