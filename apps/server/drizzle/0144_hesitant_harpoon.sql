CREATE TABLE "ai_handoffs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"from_session_id" uuid NOT NULL,
	"from_entry_id" bigint NOT NULL,
	"to_session_id" uuid NOT NULL,
	"about" text,
	"rev" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "ai_handoffs_ws_id_key" UNIQUE("workspace_id","id"),
	CONSTRAINT "ai_handoffs_key" UNIQUE("from_session_id","from_entry_id","to_session_id")
);
--> statement-breakpoint
ALTER TABLE "ai_inbox" DROP CONSTRAINT "ai_inbox_kind_check";--> statement-breakpoint
ALTER TABLE "ai_sessions" DROP CONSTRAINT "ai_sessions_kind_check";--> statement-breakpoint
DROP INDEX "ai_sessions_about_key";--> statement-breakpoint
ALTER TABLE "ai_opened_items" ADD COLUMN "handoff_id" uuid;--> statement-breakpoint
ALTER TABLE "ai_sessions" ADD COLUMN "project_id" uuid;--> statement-breakpoint
ALTER TABLE "ai_tasks" ADD COLUMN "project_id" uuid;--> statement-breakpoint
ALTER TABLE "ai_handoffs" ADD CONSTRAINT "ai_handoffs_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_handoffs" ADD CONSTRAINT "ai_handoffs_from_fk" FOREIGN KEY ("workspace_id","from_session_id") REFERENCES "public"."ai_sessions"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_handoffs" ADD CONSTRAINT "ai_handoffs_to_fk" FOREIGN KEY ("workspace_id","to_session_id") REFERENCES "public"."ai_sessions"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ai_handoffs_to_idx" ON "ai_handoffs" USING btree ("workspace_id","to_session_id");--> statement-breakpoint
ALTER TABLE "ai_opened_items" ADD CONSTRAINT "ai_opened_items_handoff_fk" FOREIGN KEY ("workspace_id","handoff_id") REFERENCES "public"."ai_handoffs"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_sessions" ADD CONSTRAINT "ai_sessions_project_fk" FOREIGN KEY ("workspace_id","project_id") REFERENCES "public"."projects"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_tasks" ADD CONSTRAINT "ai_tasks_project_fk" FOREIGN KEY ("workspace_id","project_id") REFERENCES "public"."projects"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ai_opened_items_handoff_idx" ON "ai_opened_items" USING btree ("workspace_id","handoff_id") WHERE handoff_id is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "ai_sessions_project_key" ON "ai_sessions" USING btree ("workspace_id","owner_user_id","project_id") WHERE kind = 'project';--> statement-breakpoint
CREATE UNIQUE INDEX "ai_sessions_about_key" ON "ai_sessions" USING btree ("workspace_id","owner_user_id","about_kind","about_id") WHERE kind = 'about' and about_kind is not null and parent_session_id is null and deleted_at is null;--> statement-breakpoint
ALTER TABLE "ai_inbox" ADD CONSTRAINT "ai_inbox_kind_check" CHECK (kind in ('message', 'material', 'steer', 'stop', 'answer', 'withdraw', 'regenerate', 'select', 'record', 'fork'));--> statement-breakpoint
ALTER TABLE "ai_sessions" ADD CONSTRAINT "ai_sessions_project_check" CHECK ((kind = 'project') = (project_id is not null));--> statement-breakpoint
ALTER TABLE "ai_sessions" ADD CONSTRAINT "ai_sessions_kind_check" CHECK (kind in ('main', 'project', 'outside', 'about', 'topic', 'task', 'routine_run', 'triage'));--> statement-breakpoint
ALTER TABLE "ai_tasks" ADD CONSTRAINT "ai_tasks_project_check" CHECK (project_id is null or work_item_id is null);