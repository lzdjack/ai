CREATE TABLE "request_files" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"request_id" uuid,
	"uploaded_by" uuid NOT NULL,
	"name" text NOT NULL,
	"sha256" text NOT NULL,
	"content_type" text NOT NULL,
	"size_bytes" integer NOT NULL,
	"rev" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "request_files_ws_id_key" UNIQUE("workspace_id","id")
);
--> statement-breakpoint
CREATE TABLE "ticket_requests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"deleted_by" uuid,
	"delete_reason" text,
	"delete_batch_id" uuid,
	"origin" text NOT NULL,
	"connector_id" uuid,
	"external_id" text,
	"delivery_key" text,
	"item" jsonb,
	"text" text DEFAULT '' NOT NULL,
	"created_by" uuid,
	"fields" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"status" text NOT NULL,
	"reason" text,
	"place" jsonb,
	"question" jsonb,
	"asked_user_id" uuid,
	"scope_user_id" uuid,
	"leads" jsonb,
	"moved_from_ticket_id" uuid,
	"asked_count" integer DEFAULT 0 NOT NULL,
	"ticket_id" uuid,
	"decided_by" uuid,
	"rev" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "ticket_requests_ws_id_key" UNIQUE("workspace_id","id"),
	CONSTRAINT "ticket_requests_origin_check" CHECK (origin in ('manual', 'chat', 'collect')),
	CONSTRAINT "ticket_requests_status_check" CHECK (status in ('finding', 'asking', 'waiting', 'ticketed', 'archived')),
	CONSTRAINT "ticket_requests_reason_check" CHECK (reason in ('not_found', 'handed_over', 'not_connected', 'no_model', 'quota', 'failed', 'field_unmatched', 'skipped_transient')),
	CONSTRAINT "ticket_requests_collected_check" CHECK ((origin = 'collect') = (connector_id is not null and external_id is not null and delivery_key is not null and item is not null)),
	CONSTRAINT "ticket_requests_ticketed_check" CHECK ((status = 'ticketed') = (ticket_id is not null)),
	CONSTRAINT "ticket_requests_waiting_check" CHECK (status <> 'waiting' or reason is not null)
);
--> statement-breakpoint
ALTER TABLE "collect_unmatched_items" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
DROP TABLE "collect_unmatched_items" CASCADE;--> statement-breakpoint
DROP INDEX "triggers_project_connector_key";--> statement-breakpoint
ALTER TABLE "triggers" ALTER COLUMN "project_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "request_files" ADD CONSTRAINT "request_files_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "request_files" ADD CONSTRAINT "request_files_uploaded_by_users_id_fk" FOREIGN KEY ("uploaded_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "request_files" ADD CONSTRAINT "request_files_request_fk" FOREIGN KEY ("workspace_id","request_id") REFERENCES "public"."ticket_requests"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ticket_requests" ADD CONSTRAINT "ticket_requests_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ticket_requests" ADD CONSTRAINT "ticket_requests_deleted_by_users_id_fk" FOREIGN KEY ("deleted_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ticket_requests" ADD CONSTRAINT "ticket_requests_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ticket_requests" ADD CONSTRAINT "ticket_requests_asked_user_id_users_id_fk" FOREIGN KEY ("asked_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ticket_requests" ADD CONSTRAINT "ticket_requests_scope_user_id_users_id_fk" FOREIGN KEY ("scope_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ticket_requests" ADD CONSTRAINT "ticket_requests_decided_by_users_id_fk" FOREIGN KEY ("decided_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ticket_requests" ADD CONSTRAINT "ticket_requests_connector_fk" FOREIGN KEY ("workspace_id","connector_id") REFERENCES "public"."connectors"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ticket_requests" ADD CONSTRAINT "ticket_requests_ticket_fk" FOREIGN KEY ("workspace_id","ticket_id") REFERENCES "public"."tickets"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ticket_requests" ADD CONSTRAINT "ticket_requests_moved_from_fk" FOREIGN KEY ("workspace_id","moved_from_ticket_id") REFERENCES "public"."tickets"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "request_files_request_idx" ON "request_files" USING btree ("request_id");--> statement-breakpoint
CREATE INDEX "request_files_sha_idx" ON "request_files" USING btree ("workspace_id","sha256");--> statement-breakpoint
CREATE UNIQUE INDEX "ticket_requests_delivery_key" ON "ticket_requests" USING btree ("workspace_id","connector_id","external_id","delivery_key");--> statement-breakpoint
CREATE INDEX "ticket_requests_status_idx" ON "ticket_requests" USING btree ("workspace_id","status","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "triggers_project_connector_key" ON "triggers" USING btree ("connector_id",coalesce(project_id, workspace_id)) WHERE deleted_at is null;