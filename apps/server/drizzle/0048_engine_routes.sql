CREATE TABLE "engine_routes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"repo_id" uuid,
	"cause" text DEFAULT 'any' NOT NULL,
	"position" integer NOT NULL,
	"engine" text NOT NULL,
	"model" text NOT NULL,
	"thinking" text DEFAULT 'default' NOT NULL,
	"basis_run_id" uuid,
	"rev" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "engine_routes_ws_id_key" UNIQUE("workspace_id","id"),
	CONSTRAINT "engine_routes_cause_check" CHECK (cause in ('any', 'new', 'rework')),
	CONSTRAINT "engine_routes_thinking_check" CHECK (thinking in ('default', 'low', 'high'))
);
--> statement-breakpoint
ALTER TABLE "engine_routes" ADD CONSTRAINT "engine_routes_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "engine_routes" ADD CONSTRAINT "engine_routes_project_fk" FOREIGN KEY ("workspace_id","project_id") REFERENCES "public"."projects"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "engine_routes" ADD CONSTRAINT "engine_routes_repo_fk" FOREIGN KEY ("workspace_id","repo_id") REFERENCES "public"."repos"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "engine_routes" ADD CONSTRAINT "engine_routes_basis_fk" FOREIGN KEY ("workspace_id","basis_run_id") REFERENCES "public"."eval_runs"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "engine_routes_position_idx" ON "engine_routes" USING btree ("workspace_id","position");