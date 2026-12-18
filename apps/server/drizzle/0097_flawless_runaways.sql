ALTER TABLE "ai_proactive_configs" DROP CONSTRAINT "ai_proactive_configs_interval_check";--> statement-breakpoint
ALTER TABLE "ai_proactive_configs" DROP CONSTRAINT "ai_proactive_configs_pause_check";--> statement-breakpoint
DROP INDEX "ai_feed_items_digest_idx";--> statement-breakpoint
ALTER TABLE "ai_feed_items" ADD COLUMN "finding_digests" text[];--> statement-breakpoint
ALTER TABLE "ai_proactive_configs" ADD COLUMN "schedule_id" uuid NOT NULL;--> statement-breakpoint
ALTER TABLE "schedule_fires" ADD COLUMN "finding_digests" text[];--> statement-breakpoint
ALTER TABLE "schedules" ADD COLUMN "kind" text DEFAULT 'routine' NOT NULL;--> statement-breakpoint
ALTER TABLE "ai_proactive_configs" ADD CONSTRAINT "ai_proactive_configs_schedule_fk" FOREIGN KEY ("workspace_id","schedule_id") REFERENCES "public"."schedules"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "schedules_proactive_key" ON "schedules" USING btree ("workspace_id","owner_user_id") WHERE kind = 'proactive' and deleted_at is null;--> statement-breakpoint
ALTER TABLE "ai_feed_items" DROP COLUMN "finding_digest";--> statement-breakpoint
ALTER TABLE "ai_proactive_configs" DROP COLUMN "enabled";--> statement-breakpoint
ALTER TABLE "ai_proactive_configs" DROP COLUMN "interval_kind";--> statement-breakpoint
ALTER TABLE "ai_proactive_configs" DROP COLUMN "daily_time";--> statement-breakpoint
ALTER TABLE "ai_proactive_configs" DROP COLUMN "pause_reason";--> statement-breakpoint
ALTER TABLE "ai_proactive_configs" DROP COLUMN "unseen_count";--> statement-breakpoint
ALTER TABLE "ai_proactive_configs" DROP COLUMN "next_check_at";--> statement-breakpoint
ALTER TABLE "schedules" ADD CONSTRAINT "schedules_kind_check" CHECK (kind in ('routine', 'proactive'));