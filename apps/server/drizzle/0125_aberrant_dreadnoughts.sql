CREATE TABLE "log_lookups" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"log_source_id" uuid NOT NULL,
	"ticket_id" uuid NOT NULL,
	"session_id" uuid NOT NULL,
	"tool_call_id" text NOT NULL,
	"round_no" integer,
	"query" text NOT NULL,
	"time_from" timestamp with time zone,
	"time_to" timestamp with time zone,
	"first_at" timestamp with time zone,
	"found" integer DEFAULT 0 NOT NULL,
	"truncated" boolean DEFAULT false NOT NULL,
	"outcome" text NOT NULL,
	"source_name" text NOT NULL,
	"environment_name" text NOT NULL,
	"rev" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "log_lookups_ws_id_key" UNIQUE("workspace_id","id"),
	CONSTRAINT "log_lookups_outcome_check" CHECK (outcome in ('found', 'none', 'offline', 'timeout', 'failed', 'not_allowed'))
);
--> statement-breakpoint
CREATE TABLE "log_sources" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"deleted_by" uuid,
	"delete_reason" text,
	"delete_batch_id" uuid,
	"name" text NOT NULL,
	"environment_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"enabled" boolean DEFAULT false NOT NULL,
	"runner_id" uuid,
	"paths" text[],
	"module_id" text,
	"remote_source" text,
	"timezone" text,
	"last_check" jsonb,
	"rev" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "log_sources_ws_id_key" UNIQUE("workspace_id","id"),
	CONSTRAINT "log_sources_kind_check" CHECK (kind in ('files', 'service')),
	CONSTRAINT "log_sources_name_check" CHECK (char_length(name) between 1 and 40),
	CONSTRAINT "log_sources_place_check" CHECK ((kind = 'files' and runner_id is not null and coalesce(cardinality(paths), 0) between 1 and 10
           and module_id is null and remote_source is null)
        or (kind = 'service' and module_id is not null and coalesce(char_length(remote_source), 0) between 1 and 200
           and runner_id is null and paths is null))
);
--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "log_settings" jsonb DEFAULT '{"raw_viewers":"managers","mask_fields":[]}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "log_lookups" ADD CONSTRAINT "log_lookups_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "log_lookups" ADD CONSTRAINT "log_lookups_project_fk" FOREIGN KEY ("workspace_id","project_id") REFERENCES "public"."projects"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "log_lookups" ADD CONSTRAINT "log_lookups_source_fk" FOREIGN KEY ("workspace_id","log_source_id") REFERENCES "public"."log_sources"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "log_lookups" ADD CONSTRAINT "log_lookups_ticket_fk" FOREIGN KEY ("workspace_id","ticket_id") REFERENCES "public"."tickets"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "log_sources" ADD CONSTRAINT "log_sources_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "log_sources" ADD CONSTRAINT "log_sources_deleted_by_users_id_fk" FOREIGN KEY ("deleted_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "log_sources" ADD CONSTRAINT "log_sources_project_fk" FOREIGN KEY ("workspace_id","project_id") REFERENCES "public"."projects"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "log_sources" ADD CONSTRAINT "log_sources_env_fk" FOREIGN KEY ("workspace_id","environment_id") REFERENCES "public"."environments"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "log_sources" ADD CONSTRAINT "log_sources_runner_fk" FOREIGN KEY ("workspace_id","runner_id") REFERENCES "public"."runners"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "log_lookups_project_idx" ON "log_lookups" USING btree ("project_id","created_at");--> statement-breakpoint
CREATE INDEX "log_lookups_ticket_idx" ON "log_lookups" USING btree ("ticket_id","created_at");--> statement-breakpoint
CREATE INDEX "log_lookups_source_idx" ON "log_lookups" USING btree ("log_source_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "log_sources_name_key" ON "log_sources" USING btree ("project_id","environment_id","name") WHERE deleted_at is null;