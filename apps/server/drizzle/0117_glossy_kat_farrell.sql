CREATE TABLE "skill_stage_bindings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"deleted_by" uuid,
	"delete_reason" text,
	"delete_batch_id" uuid,
	"stage" text NOT NULL,
	"skill_id" uuid,
	"version_no" integer,
	"rev" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "skill_stage_bindings_ws_id_key" UNIQUE("workspace_id","id")
);
--> statement-breakpoint
ALTER TABLE "skills" DROP CONSTRAINT "skills_kind_check";--> statement-breakpoint
ALTER TABLE "skill_stage_bindings" ADD CONSTRAINT "skill_stage_bindings_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "skill_stage_bindings" ADD CONSTRAINT "skill_stage_bindings_deleted_by_users_id_fk" FOREIGN KEY ("deleted_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "skill_stage_bindings" ADD CONSTRAINT "skill_stage_bindings_skill_fk" FOREIGN KEY ("workspace_id","skill_id") REFERENCES "public"."skills"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "skill_stage_bindings_stage_key" ON "skill_stage_bindings" USING btree ("workspace_id","stage") WHERE deleted_at is null;--> statement-breakpoint
CREATE INDEX "node_runs_used_skills_idx" ON "node_runs" USING btree ("workspace_id","finished_at") WHERE used_skill_versions <> '[]'::jsonb;--> statement-breakpoint
ALTER TABLE "skills" DROP COLUMN "kind";