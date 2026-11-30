CREATE TABLE "craft_mappings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"slot" text NOT NULL,
	"project_id" uuid,
	"repo_id" uuid,
	"env_id" uuid,
	"module_id" text NOT NULL,
	"tool" text NOT NULL,
	"rev" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "craft_mappings_ws_id_key" UNIQUE("workspace_id","id"),
	CONSTRAINT "craft_mappings_level_check" CHECK ((repo_id is null) = (env_id is null) and (repo_id is null or project_id is not null))
);
--> statement-breakpoint
ALTER TABLE "node_runs" ADD COLUMN "actor_user_id" uuid;--> statement-breakpoint
ALTER TABLE "craft_mappings" ADD CONSTRAINT "craft_mappings_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "craft_mappings" ADD CONSTRAINT "craft_mappings_project_fk" FOREIGN KEY ("workspace_id","project_id") REFERENCES "public"."projects"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "craft_mappings" ADD CONSTRAINT "craft_mappings_repo_fk" FOREIGN KEY ("workspace_id","repo_id") REFERENCES "public"."repos"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "craft_mappings" ADD CONSTRAINT "craft_mappings_env_fk" FOREIGN KEY ("workspace_id","env_id") REFERENCES "public"."environments"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "craft_mappings_level_key" ON "craft_mappings" USING btree ("workspace_id","slot",coalesce("project_id", '00000000-0000-0000-0000-000000000000'::uuid),coalesce("repo_id", '00000000-0000-0000-0000-000000000000'::uuid),coalesce("env_id", '00000000-0000-0000-0000-000000000000'::uuid)) WHERE "craft_mappings"."deleted_at" is null;