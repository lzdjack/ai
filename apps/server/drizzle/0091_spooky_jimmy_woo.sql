ALTER TABLE "user_changes" DROP CONSTRAINT "user_changes_kind_check";--> statement-breakpoint
ALTER TABLE "schedule_fires" ADD COLUMN "outcome" text;--> statement-breakpoint
ALTER TABLE "schedule_fires" ADD COLUMN "reason" text;--> statement-breakpoint
ALTER TABLE "schedule_fires" ADD COLUMN "finished_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "schedules" ADD COLUMN "title" text NOT NULL;--> statement-breakpoint
ALTER TABLE "schedules" ADD COLUMN "prompt" text NOT NULL;--> statement-breakpoint
ALTER TABLE "schedules" ADD COLUMN "session_id" uuid NOT NULL;--> statement-breakpoint
ALTER TABLE "schedules" ADD COLUMN "pause_reason" text;--> statement-breakpoint
ALTER TABLE "schedules" ADD COLUMN "next_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "schedules" ADD COLUMN "unseen_runs" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "schedules" ADD CONSTRAINT "schedules_session_fk" FOREIGN KEY ("workspace_id","session_id") REFERENCES "public"."ai_sessions"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "schedule_fires" ADD CONSTRAINT "schedule_fires_outcome_check" CHECK (outcome in ('done', 'failed', 'skipped'));--> statement-breakpoint
ALTER TABLE "schedules" ADD CONSTRAINT "schedules_pause_reason_check" CHECK (pause_reason in ('by_user', 'unseen', 'owner_left'));--> statement-breakpoint
ALTER TABLE "user_changes" ADD CONSTRAINT "user_changes_kind_check" CHECK (kind in ('session_created', 'session_deleted', 'inbox_item', 'card_count', 'task_updated', 'routine_updated'));