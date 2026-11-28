CREATE TABLE "collect_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"connector_id" uuid NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone,
	"ok" boolean,
	"attempts" integer DEFAULT 1 NOT NULL,
	"error" text,
	"fetched" integer DEFAULT 0 NOT NULL,
	"created" integer DEFAULT 0 NOT NULL,
	"items" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"rev" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "collect_runs_ws_id_key" UNIQUE("workspace_id","id")
);
--> statement-breakpoint
CREATE TABLE "collect_unmatched_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"connector_id" uuid NOT NULL,
	"external_id" text NOT NULL,
	"delivery_key" text NOT NULL,
	"status" text NOT NULL,
	"candidate_project_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"item" jsonb NOT NULL,
	"ticket_id" uuid,
	"resolved_by" uuid,
	"rev" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "collect_unmatched_items_ws_id_key" UNIQUE("workspace_id","id"),
	CONSTRAINT "collect_unmatched_items_status_check" CHECK (status in ('unassigned', 'multi_matched', 'skipped_transient', 'resolved', 'archived'))
);
--> statement-breakpoint
CREATE TABLE "identities" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"connector_id" uuid NOT NULL,
	"external_id" text NOT NULL,
	"external_display" text DEFAULT '' NOT NULL,
	"rev" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "identities_ws_id_key" UNIQUE("workspace_id","id")
);
--> statement-breakpoint
CREATE TABLE "identity_issues" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"ticket_id" uuid NOT NULL,
	"connector_id" uuid NOT NULL,
	"external_id" text,
	"external_display" text,
	"status" text DEFAULT 'open' NOT NULL,
	"resolution" text,
	"resolved_by" uuid,
	"rev" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "identity_issues_ws_id_key" UNIQUE("workspace_id","id"),
	CONSTRAINT "identity_issues_status_check" CHECK (status in ('open', 'resolved', 'cancelled')),
	CONSTRAINT "identity_issues_resolution_check" CHECK (resolution in ('identity', 'temp_override', 'cancelled'))
);
--> statement-breakpoint
CREATE TABLE "triggers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"connector_id" uuid NOT NULL,
	"mode" text DEFAULT 'poll' NOT NULL,
	"webhook_secret_id" uuid,
	"poll_interval_sec" integer DEFAULT 120 NOT NULL,
	"retry_count" integer DEFAULT 3 NOT NULL,
	"stale_after_sec" integer DEFAULT 900 NOT NULL,
	"collect_since" timestamp with time zone DEFAULT now() NOT NULL,
	"condition" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"env_field_mapping" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"priority_mapping" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"rev" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "triggers_ws_id_key" UNIQUE("workspace_id","id"),
	CONSTRAINT "triggers_mode_check" CHECK (mode in ('poll', 'webhook'))
);
--> statement-breakpoint
ALTER TABLE "tickets" ADD COLUMN "external_key" text;--> statement-breakpoint
ALTER TABLE "tickets" ADD COLUMN "source_url" text;--> statement-breakpoint
ALTER TABLE "tickets" ADD COLUMN "source_snapshot" jsonb;--> statement-breakpoint
ALTER TABLE "tickets" ADD COLUMN "snapshot_hash" text;--> statement-breakpoint
ALTER TABLE "tickets" ADD COLUMN "repro_env_code" text;--> statement-breakpoint
ALTER TABLE "collect_runs" ADD CONSTRAINT "collect_runs_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "collect_runs" ADD CONSTRAINT "collect_runs_connector_fk" FOREIGN KEY ("workspace_id","connector_id") REFERENCES "public"."connectors"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "collect_unmatched_items" ADD CONSTRAINT "collect_unmatched_items_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "collect_unmatched_items" ADD CONSTRAINT "collect_unmatched_items_resolved_by_users_id_fk" FOREIGN KEY ("resolved_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "collect_unmatched_items" ADD CONSTRAINT "collect_unmatched_items_connector_fk" FOREIGN KEY ("workspace_id","connector_id") REFERENCES "public"."connectors"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "identities" ADD CONSTRAINT "identities_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "identities" ADD CONSTRAINT "identities_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "identities" ADD CONSTRAINT "identities_connector_fk" FOREIGN KEY ("workspace_id","connector_id") REFERENCES "public"."connectors"("workspace_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "identity_issues" ADD CONSTRAINT "identity_issues_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "identity_issues" ADD CONSTRAINT "identity_issues_resolved_by_users_id_fk" FOREIGN KEY ("resolved_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "identity_issues" ADD CONSTRAINT "identity_issues_project_fk" FOREIGN KEY ("workspace_id","project_id") REFERENCES "public"."projects"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "identity_issues" ADD CONSTRAINT "identity_issues_ticket_fk" FOREIGN KEY ("workspace_id","ticket_id") REFERENCES "public"."tickets"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "identity_issues" ADD CONSTRAINT "identity_issues_connector_fk" FOREIGN KEY ("workspace_id","connector_id") REFERENCES "public"."connectors"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "triggers" ADD CONSTRAINT "triggers_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "triggers" ADD CONSTRAINT "triggers_project_fk" FOREIGN KEY ("workspace_id","project_id") REFERENCES "public"."projects"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "triggers" ADD CONSTRAINT "triggers_connector_fk" FOREIGN KEY ("workspace_id","connector_id") REFERENCES "public"."connectors"("workspace_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "triggers" ADD CONSTRAINT "triggers_webhook_secret_fk" FOREIGN KEY ("workspace_id","webhook_secret_id") REFERENCES "public"."secret_items"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "collect_runs_connector_idx" ON "collect_runs" USING btree ("connector_id","started_at");--> statement-breakpoint
CREATE UNIQUE INDEX "collect_unmatched_items_key" ON "collect_unmatched_items" USING btree ("workspace_id","connector_id","external_id","delivery_key");--> statement-breakpoint
CREATE UNIQUE INDEX "identities_external_key" ON "identities" USING btree ("workspace_id","connector_id","external_id");--> statement-breakpoint
CREATE INDEX "identities_user_idx" ON "identities" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "identity_issues_open_key" ON "identity_issues" USING btree ("ticket_id","connector_id",coalesce(external_id, '')) WHERE status = 'open';--> statement-breakpoint
CREATE UNIQUE INDEX "triggers_project_connector_key" ON "triggers" USING btree ("project_id","connector_id") WHERE deleted_at is null;--> statement-breakpoint
CREATE INDEX "triggers_connector_idx" ON "triggers" USING btree ("connector_id");