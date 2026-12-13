ALTER TABLE "workspace_modules" ADD COLUMN "run_by" text DEFAULT 'author' NOT NULL;--> statement-breakpoint
ALTER TABLE "workspace_modules" ADD COLUMN "service_url" text;--> statement-breakpoint
ALTER TABLE "workspace_modules" ADD COLUMN "call_limits" jsonb;--> statement-breakpoint
ALTER TABLE "workspace_modules" ADD CONSTRAINT "workspace_modules_run_by_check" CHECK (run_by in ('author', 'self'));--> statement-breakpoint
ALTER TABLE "workspace_modules" ADD CONSTRAINT "workspace_modules_service_url_check" CHECK ((run_by = 'self') = (service_url is not null));