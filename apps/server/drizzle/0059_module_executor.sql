ALTER TABLE "workspace_modules" DROP CONSTRAINT "workspace_modules_run_by_check";--> statement-breakpoint
ALTER TABLE "workspace_modules" ADD COLUMN "runner_id" uuid;--> statement-breakpoint
ALTER TABLE "workspace_modules" ADD COLUMN "deploy_secret_id" uuid;--> statement-breakpoint
ALTER TABLE "workspace_modules" ADD CONSTRAINT "workspace_modules_runner_fk" FOREIGN KEY ("workspace_id","runner_id") REFERENCES "public"."runners"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workspace_modules" ADD CONSTRAINT "workspace_modules_deploy_secret_fk" FOREIGN KEY ("workspace_id","deploy_secret_id") REFERENCES "public"."secret_items"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workspace_modules" ADD CONSTRAINT "workspace_modules_runner_check" CHECK ((run_by = 'executor') = (runner_id is not null) and (deploy_secret_id is null or run_by = 'executor'));--> statement-breakpoint
ALTER TABLE "workspace_modules" ADD CONSTRAINT "workspace_modules_run_by_check" CHECK (run_by in ('author', 'self', 'executor'));