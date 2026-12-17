ALTER TABLE "skills" DROP CONSTRAINT "skills_kind_check";--> statement-breakpoint
ALTER TABLE "schedule_fires" ADD COLUMN "result" jsonb;--> statement-breakpoint
ALTER TABLE "schedules" ADD COLUMN "deliver" text DEFAULT 'routine' NOT NULL;--> statement-breakpoint
ALTER TABLE "schedules" ADD COLUMN "skill_id" uuid;--> statement-breakpoint
ALTER TABLE "schedules" ADD COLUMN "skill_version" integer;--> statement-breakpoint
ALTER TABLE "schedules" ADD CONSTRAINT "schedules_skill_fk" FOREIGN KEY ("workspace_id","skill_id") REFERENCES "public"."skills"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "schedule_fires" DROP COLUMN "counts";--> statement-breakpoint
ALTER TABLE "schedule_fires" DROP COLUMN "note";--> statement-breakpoint
ALTER TABLE "schedules" DROP COLUMN "briefing";--> statement-breakpoint
ALTER TABLE "skills" ADD CONSTRAINT "skills_kind_check" CHECK (kind in ('coding', 'verify', 'card'));--> statement-breakpoint
ALTER TABLE "schedules" ADD CONSTRAINT "schedules_deliver_check" CHECK (deliver in ('routine', 'main'));