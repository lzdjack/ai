CREATE TABLE "ai_feed_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"source_key" text NOT NULL,
	"schedule_id" uuid,
	"schedule_fire_id" uuid,
	"title" text NOT NULL,
	"summary" text DEFAULT '' NOT NULL,
	"tone" text DEFAULT 'normal' NOT NULL,
	"card" jsonb,
	"skill" jsonb,
	"finding_digest" text,
	"read_at" timestamp with time zone,
	"dismissed_until" timestamp with time zone,
	"rev" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "ai_feed_items_ws_id_key" UNIQUE("workspace_id","id"),
	CONSTRAINT "ai_feed_items_kind_check" CHECK (kind in ('proactive', 'routine')),
	CONSTRAINT "ai_feed_items_tone_check" CHECK (tone in ('normal', 'blue', 'orange', 'red', 'green'))
);
--> statement-breakpoint
CREATE TABLE "ai_proactive_configs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"enabled" boolean DEFAULT false NOT NULL,
	"checks" text[] DEFAULT '{stale_reviews,stuck_tasks,pending_releases}'::text[] NOT NULL,
	"interval_kind" text DEFAULT '2h' NOT NULL,
	"daily_time" text DEFAULT '10:00' NOT NULL,
	"stale_hours" integer DEFAULT 24 NOT NULL,
	"pause_reason" text,
	"unseen_count" integer DEFAULT 0 NOT NULL,
	"next_check_at" timestamp with time zone,
	"last_checked_at" timestamp with time zone,
	"last_summary" jsonb,
	"manual_checked_at" timestamp with time zone,
	"rev" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "ai_proactive_configs_ws_id_key" UNIQUE("workspace_id","id"),
	CONSTRAINT "ai_proactive_configs_interval_check" CHECK (interval_kind in ('1h', '2h', '4h', 'daily')),
	CONSTRAINT "ai_proactive_configs_pause_check" CHECK (pause_reason in ('unseen', 'owner_left')),
	CONSTRAINT "ai_proactive_configs_stale_hours_check" CHECK (stale_hours in (4, 12, 24, 48))
);
--> statement-breakpoint
ALTER TABLE "user_changes" DROP CONSTRAINT "user_changes_kind_check";--> statement-breakpoint
ALTER TABLE "ai_feed_items" ADD CONSTRAINT "ai_feed_items_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_feed_items" ADD CONSTRAINT "ai_feed_items_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_feed_items" ADD CONSTRAINT "ai_feed_items_schedule_fk" FOREIGN KEY ("workspace_id","schedule_id") REFERENCES "public"."schedules"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_feed_items" ADD CONSTRAINT "ai_feed_items_fire_fk" FOREIGN KEY ("workspace_id","schedule_fire_id") REFERENCES "public"."schedule_fires"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_proactive_configs" ADD CONSTRAINT "ai_proactive_configs_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_proactive_configs" ADD CONSTRAINT "ai_proactive_configs_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "ai_feed_items_fire_key" ON "ai_feed_items" USING btree ("workspace_id","schedule_fire_id") WHERE schedule_fire_id is not null and deleted_at is null;--> statement-breakpoint
CREATE INDEX "ai_feed_items_user_created_idx" ON "ai_feed_items" USING btree ("workspace_id","user_id","created_at");--> statement-breakpoint
CREATE INDEX "ai_feed_items_digest_idx" ON "ai_feed_items" USING btree ("workspace_id","user_id","source_key","finding_digest") WHERE finding_digest is not null and deleted_at is null;--> statement-breakpoint
CREATE UNIQUE INDEX "ai_proactive_configs_user_key" ON "ai_proactive_configs" USING btree ("workspace_id","user_id") WHERE deleted_at is null;--> statement-breakpoint
ALTER TABLE "user_changes" ADD CONSTRAINT "user_changes_kind_check" CHECK (kind in ('session_created', 'session_deleted', 'inbox_item', 'card_count', 'task_updated', 'routine_updated', 'feed_updated'));