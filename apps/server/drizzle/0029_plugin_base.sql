CREATE TABLE "module_records" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"module_id" text NOT NULL,
	"project_id" uuid,
	"ticket_id" uuid,
	"entity_type" text NOT NULL,
	"data" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_by" uuid,
	"rev" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "module_records_ws_id_key" UNIQUE("workspace_id","id")
);
--> statement-breakpoint
CREATE TABLE "workspace_modules" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"module_id" text NOT NULL,
	"version" text NOT NULL,
	"status" text NOT NULL,
	"manifest_json" jsonb NOT NULL,
	"manifest_sha256" text NOT NULL,
	"approved_permissions" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"approved_host_scopes" text[] DEFAULT '{}'::text[] NOT NULL,
	"installed_by" uuid,
	"uninstalled_at" timestamp with time zone,
	"grants_snapshot" jsonb,
	"rev" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "workspace_modules_ws_id_key" UNIQUE("workspace_id","id"),
	CONSTRAINT "workspace_modules_status_check" CHECK (status in ('enabled', 'disabled', 'uninstalled'))
);
--> statement-breakpoint
ALTER TABLE "module_records" ADD CONSTRAINT "module_records_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "module_records" ADD CONSTRAINT "module_records_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "module_records" ADD CONSTRAINT "module_records_project_fk" FOREIGN KEY ("workspace_id","project_id") REFERENCES "public"."projects"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "module_records" ADD CONSTRAINT "module_records_ticket_fk" FOREIGN KEY ("workspace_id","ticket_id") REFERENCES "public"."tickets"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workspace_modules" ADD CONSTRAINT "workspace_modules_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workspace_modules" ADD CONSTRAINT "workspace_modules_installed_by_users_id_fk" FOREIGN KEY ("installed_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "module_records_module_idx" ON "module_records" USING btree ("workspace_id","module_id","ticket_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "workspace_modules_module_key" ON "workspace_modules" USING btree ("workspace_id","module_id");--> statement-breakpoint
CREATE UNIQUE INDEX "module_configs_level_key" ON "module_configs" USING btree ("workspace_id","module_id","scope",coalesce("scope_id", '00000000-0000-0000-0000-000000000000'::uuid)) WHERE "module_configs"."deleted_at" is null;--> statement-breakpoint
ALTER TABLE "module_configs" ADD CONSTRAINT "module_configs_scope_id_check" CHECK ((scope = 'workspace') = (scope_id is null));