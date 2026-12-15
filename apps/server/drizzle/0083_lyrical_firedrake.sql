ALTER TABLE "ai_tasks" DROP CONSTRAINT "ai_tasks_kind_check";--> statement-breakpoint
ALTER TABLE "acceptance_checks" ADD COLUMN "work_item_id" uuid NOT NULL;--> statement-breakpoint
ALTER TABLE "acceptance_checks" ADD COLUMN "branch" text NOT NULL;--> statement-breakpoint
ALTER TABLE "acceptance_checks" ADD COLUMN "heads" jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "acceptance_checks" ADD COLUMN "tests" text[] NOT NULL;--> statement-breakpoint
CREATE INDEX "acceptance_checks_work_item_idx" ON "acceptance_checks" USING btree ("work_item_id");--> statement-breakpoint
ALTER TABLE "acceptance_checks" ADD CONSTRAINT "acceptance_checks_task_key" UNIQUE("task_id");--> statement-breakpoint
ALTER TABLE "ai_tasks" ADD CONSTRAINT "ai_tasks_kind_check" CHECK (kind in ('code', 'research', 'acceptance'));