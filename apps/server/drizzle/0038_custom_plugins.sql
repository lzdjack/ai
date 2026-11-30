CREATE TABLE "custom_plugins" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"deleted_by" uuid,
	"delete_reason" text,
	"delete_batch_id" uuid,
	"module_id" text NOT NULL,
	"kind" text NOT NULL,
	"source" text,
	"spec" jsonb NOT NULL,
	"place" text DEFAULT 'both' NOT NULL,
	"manifest_json" jsonb NOT NULL,
	"rev" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "custom_plugins_ws_id_key" UNIQUE("workspace_id","id"),
	CONSTRAINT "custom_plugins_kind_check" CHECK (kind in ('mcp', 'yaml')),
	CONSTRAINT "custom_plugins_place_check" CHECK (place in ('both', 'flow', 'ticket')),
	CONSTRAINT "custom_plugins_source_check" CHECK ((kind = 'yaml') = (source is not null))
);
--> statement-breakpoint
ALTER TABLE "flow_instances" DROP CONSTRAINT "flow_instances_kind_check";--> statement-breakpoint
ALTER TABLE "custom_plugins" ADD CONSTRAINT "custom_plugins_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "custom_plugins" ADD CONSTRAINT "custom_plugins_deleted_by_users_id_fk" FOREIGN KEY ("deleted_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "custom_plugins_module_key" ON "custom_plugins" USING btree ("workspace_id","module_id");--> statement-breakpoint
ALTER TABLE "flow_instances" ADD CONSTRAINT "flow_instances_kind_check" CHECK (kind in ('round', 'delivery', 'bundle', 'eval', 'trial_build', 'health_check', 'rollback', 'plugin_run'));