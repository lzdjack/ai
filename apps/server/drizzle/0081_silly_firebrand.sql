ALTER TABLE "git_pushes" ALTER COLUMN "node_run_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "git_pushes" ADD COLUMN "task_id" uuid;--> statement-breakpoint
ALTER TABLE "git_pushes" ADD CONSTRAINT "git_pushes_task_fk" FOREIGN KEY ("workspace_id","task_id") REFERENCES "public"."ai_tasks"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "git_pushes" ADD CONSTRAINT "git_pushes_whose_check" CHECK ((node_run_id is null) <> (task_id is null));