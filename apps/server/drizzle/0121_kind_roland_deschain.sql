ALTER TABLE "shared_lessons" ALTER COLUMN "proposed_by" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "ai_settings" ADD COLUMN "learn_from_feedback" boolean DEFAULT true NOT NULL;--> statement-breakpoint
CREATE INDEX "work_items_lesson_draft_idx" ON "work_items" USING btree ("workspace_id","updated_at") WHERE kind = 'lesson_draft';--> statement-breakpoint
CREATE INDEX "shared_lessons_topic_idx" ON "shared_lessons" USING btree ("workspace_id","topic") WHERE topic is not null;--> statement-breakpoint
ALTER TABLE "shared_lessons" ADD CONSTRAINT "shared_lessons_learned_check" CHECK (("shared_lessons"."source" = 'feedback') = ("shared_lessons"."proposed_by" is null) and ("shared_lessons"."source" = 'feedback') = ("shared_lessons"."topic" is not null));