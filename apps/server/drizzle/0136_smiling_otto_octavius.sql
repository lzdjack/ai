CREATE TABLE "plugin_links" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"module_id" text NOT NULL,
	"need" text NOT NULL,
	"project_id" uuid,
	"to_module_id" text NOT NULL,
	"target" text NOT NULL,
	"args" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"agreed_by" uuid,
	"rev" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "plugin_links_ws_id_key" UNIQUE("workspace_id","id")
);
--> statement-breakpoint
ALTER TABLE "ai_usage" DROP CONSTRAINT "ai_usage_source_check";--> statement-breakpoint
ALTER TABLE "plugin_links" ADD CONSTRAINT "plugin_links_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "plugin_links" ADD CONSTRAINT "plugin_links_agreed_by_users_id_fk" FOREIGN KEY ("agreed_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "plugin_links" ADD CONSTRAINT "plugin_links_project_fk" FOREIGN KEY ("workspace_id","project_id") REFERENCES "public"."projects"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "plugin_links_level_key" ON "plugin_links" USING btree ("workspace_id","module_id","need",coalesce("project_id", '00000000-0000-0000-0000-000000000000'::uuid)) WHERE "plugin_links"."deleted_at" is null;--> statement-breakpoint
ALTER TABLE "ai_usage" ADD CONSTRAINT "ai_usage_source_check" CHECK (source in ('talk', 'task', 'routine', 'triage', 'find', 'review', 'learn', 'plugin'));