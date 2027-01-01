ALTER TABLE "ai_tasks" ADD COLUMN "merge_into" uuid;--> statement-breakpoint
ALTER TABLE "ai_tasks" ADD COLUMN "merge_into_type" text;--> statement-breakpoint
ALTER TABLE "ai_tasks" ADD COLUMN "merge_left" text;--> statement-breakpoint
ALTER TABLE "ai_tasks" ADD CONSTRAINT "ai_tasks_merge_into_type_check" CHECK (merge_into_type in ('ticket', 'task'));--> statement-breakpoint
ALTER TABLE "ai_tasks" ADD CONSTRAINT "ai_tasks_merge_left_check" CHECK (merge_left in ('own', 'task'));--> statement-breakpoint
ALTER TABLE "ai_tasks" ADD CONSTRAINT "ai_tasks_merge_into_check" CHECK ((merge_into is null) = (merge_into_type is null) and (merge_left is null or merge_into is not null));