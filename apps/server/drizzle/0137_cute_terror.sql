CREATE TABLE "item_kind_versions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"item_kind_id" uuid NOT NULL,
	"version_no" integer NOT NULL,
	"spec" jsonb NOT NULL,
	"origin" text NOT NULL,
	"created_by" uuid NOT NULL,
	"rev" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "item_kind_versions_ws_id_key" UNIQUE("workspace_id","id"),
	CONSTRAINT "item_kind_versions_no_key" UNIQUE("item_kind_id","version_no"),
	CONSTRAINT "item_kind_versions_origin_check" CHECK (origin in ('edit', 'default', 'revert'))
);
--> statement-breakpoint
CREATE TABLE "item_kinds" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"deleted_by" uuid,
	"delete_reason" text,
	"delete_batch_id" uuid,
	"kind" text NOT NULL,
	"prefix" text NOT NULL,
	"current_version_no" integer DEFAULT 0 NOT NULL,
	"off" boolean DEFAULT false NOT NULL,
	"rev" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "item_kinds_ws_id_key" UNIQUE("workspace_id","id"),
	CONSTRAINT "item_kinds_prefix_check" CHECK (prefix ~ '^[A-Z]{1,4}$')
);
--> statement-breakpoint
ALTER TABLE "tickets" DROP CONSTRAINT "tickets_kind_check";--> statement-breakpoint
ALTER TABLE "ai_tasks" DROP CONSTRAINT "ai_tasks_work_item_kind_check";--> statement-breakpoint
ALTER TABLE "tickets" ADD COLUMN "no_prefix" text DEFAULT 'M' NOT NULL;--> statement-breakpoint
ALTER TABLE "tickets" ADD COLUMN "no" text GENERATED ALWAYS AS (no_prefix || '-' || seq_no::text) STORED;--> statement-breakpoint
ALTER TABLE "item_kind_versions" ADD CONSTRAINT "item_kind_versions_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "item_kind_versions" ADD CONSTRAINT "item_kind_versions_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "item_kind_versions" ADD CONSTRAINT "item_kind_versions_kind_fk" FOREIGN KEY ("workspace_id","item_kind_id") REFERENCES "public"."item_kinds"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "item_kinds" ADD CONSTRAINT "item_kinds_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "item_kinds" ADD CONSTRAINT "item_kinds_deleted_by_users_id_fk" FOREIGN KEY ("deleted_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "item_kinds_kind_key" ON "item_kinds" USING btree ("workspace_id","kind") WHERE deleted_at is null;--> statement-breakpoint
CREATE UNIQUE INDEX "item_kinds_prefix_key" ON "item_kinds" USING btree ("workspace_id","prefix") WHERE deleted_at is null and kind not in ('bug', 'requirement');--> statement-breakpoint
CREATE INDEX "flow_instances_ticket_idx" ON "flow_instances" USING btree ("ticket_id");--> statement-breakpoint
CREATE INDEX "tickets_no_idx" ON "tickets" USING btree ("workspace_id","no");