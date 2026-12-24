CREATE TABLE "shared_lessons" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"deleted_by" uuid,
	"delete_reason" text,
	"delete_batch_id" uuid,
	"project_id" uuid,
	"used_for" text DEFAULT 'fix' NOT NULL,
	"text" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"proposed_by" uuid NOT NULL,
	"decided_by" uuid,
	"decided_at" timestamp with time zone,
	"reject_reason" text,
	"source" text NOT NULL,
	"match" text,
	"topic" text,
	"source_ticket_id" uuid,
	"source_trust" text NOT NULL,
	"replaces_id" uuid,
	"ticket_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"rev" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "shared_lessons_ws_id_key" UNIQUE("workspace_id","id"),
	CONSTRAINT "shared_lessons_used_for_check" CHECK (used_for in ('fix', 'triage')),
	CONSTRAINT "shared_lessons_status_check" CHECK (status in ('pending', 'active', 'rejected', 'disabled')),
	CONSTRAINT "shared_lessons_source_check" CHECK (source in ('chat', 'review', 'feedback', 'place', 'manual')),
	CONSTRAINT "shared_lessons_source_trust_check" CHECK (source_trust in ('trusted', 'untrusted')),
	CONSTRAINT "shared_lessons_text_check" CHECK (char_length(text) between 1 and 300),
	CONSTRAINT "shared_lessons_match_check" CHECK (case when used_for = 'triage' then (match is null) = (project_id is null) and coalesce(char_length(match), 1) between 1 and 60 else match is null end)
);
--> statement-breakpoint
ALTER TABLE "triage_rules" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
DROP TABLE "triage_rules" CASCADE;--> statement-breakpoint
ALTER TABLE "memory_items" DROP CONSTRAINT "memory_items_scope_check";--> statement-breakpoint
ALTER TABLE "memory_items" DROP CONSTRAINT "memory_items_owner_check";--> statement-breakpoint
ALTER TABLE "memory_items" DROP CONSTRAINT "memory_items_author_user_id_users_id_fk";
--> statement-breakpoint
ALTER TABLE "memory_items" ALTER COLUMN "owner_user_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "rounds" ADD COLUMN "lessons_snapshot" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "memory_items" ADD COLUMN "project_id" uuid;--> statement-breakpoint
ALTER TABLE "memory_items" ADD COLUMN "share" text DEFAULT 'private' NOT NULL;--> statement-breakpoint
ALTER TABLE "shared_lessons" ADD CONSTRAINT "shared_lessons_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shared_lessons" ADD CONSTRAINT "shared_lessons_deleted_by_users_id_fk" FOREIGN KEY ("deleted_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shared_lessons" ADD CONSTRAINT "shared_lessons_proposed_by_users_id_fk" FOREIGN KEY ("proposed_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shared_lessons" ADD CONSTRAINT "shared_lessons_decided_by_users_id_fk" FOREIGN KEY ("decided_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shared_lessons" ADD CONSTRAINT "shared_lessons_project_fk" FOREIGN KEY ("workspace_id","project_id") REFERENCES "public"."projects"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shared_lessons" ADD CONSTRAINT "shared_lessons_ticket_fk" FOREIGN KEY ("workspace_id","source_ticket_id") REFERENCES "public"."tickets"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shared_lessons" ADD CONSTRAINT "shared_lessons_replaces_fk" FOREIGN KEY ("workspace_id","replaces_id") REFERENCES "public"."shared_lessons"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "shared_lessons_use_idx" ON "shared_lessons" USING btree ("workspace_id","used_for","status","project_id") WHERE deleted_at is null;--> statement-breakpoint
CREATE INDEX "shared_lessons_proposer_pending_idx" ON "shared_lessons" USING btree ("workspace_id","proposed_by") WHERE status = 'pending' and deleted_at is null;--> statement-breakpoint
ALTER TABLE "memory_items" ADD CONSTRAINT "memory_items_project_fk" FOREIGN KEY ("workspace_id","project_id") REFERENCES "public"."projects"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "memory_items" DROP COLUMN "scope";--> statement-breakpoint
ALTER TABLE "memory_items" DROP COLUMN "author_user_id";--> statement-breakpoint
ALTER TABLE "memory_items" ADD CONSTRAINT "memory_items_share_check" CHECK (share in ('private', 'suggested', 'declined'));