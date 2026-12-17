ALTER TABLE "schedule_fires" ADD COLUMN "counts" jsonb;--> statement-breakpoint
ALTER TABLE "schedule_fires" ADD COLUMN "note" text;--> statement-breakpoint
ALTER TABLE "schedules" ADD COLUMN "briefing" boolean DEFAULT false NOT NULL;