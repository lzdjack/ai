CREATE TABLE "scoped_configs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"scope_type" text DEFAULT 'workspace' NOT NULL,
	"scope_id" uuid,
	"values" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"locked_keys" text[] DEFAULT '{}'::text[] NOT NULL,
	"saved" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"rev" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "scoped_configs_ws_id_key" UNIQUE("workspace_id","id"),
	CONSTRAINT "scoped_configs_scope_check" CHECK (scope_type in ('workspace', 'org_unit', 'project'))
);
--> statement-breakpoint
ALTER TABLE "scoped_configs" ADD CONSTRAINT "scoped_configs_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "scoped_configs_scope_key" ON "scoped_configs" USING btree ("workspace_id","scope_type",coalesce("scope_id", '00000000-0000-0000-0000-000000000000'::uuid)) WHERE deleted_at is null;