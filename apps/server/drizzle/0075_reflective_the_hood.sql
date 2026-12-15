CREATE TABLE "git_pushes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"repo_id" uuid NOT NULL,
	"node_run_id" uuid NOT NULL,
	"runner_id" uuid,
	"ref" text NOT NULL,
	"old_sha" text NOT NULL,
	"new_sha" text NOT NULL,
	"outcome" text NOT NULL,
	"reason" text,
	"via" text NOT NULL,
	"rev" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "git_pushes_ws_id_key" UNIQUE("workspace_id","id"),
	CONSTRAINT "git_pushes_outcome_check" CHECK (outcome in ('pushed', 'refused')),
	CONSTRAINT "git_pushes_via_check" CHECK (via in ('proxy', 'runner'))
);
--> statement-breakpoint
ALTER TABLE "git_pushes" ADD CONSTRAINT "git_pushes_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "git_pushes" ADD CONSTRAINT "git_pushes_project_fk" FOREIGN KEY ("workspace_id","project_id") REFERENCES "public"."projects"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "git_pushes" ADD CONSTRAINT "git_pushes_repo_fk" FOREIGN KEY ("workspace_id","repo_id") REFERENCES "public"."repos"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "git_pushes_head_idx" ON "git_pushes" USING btree ("repo_id","new_sha");