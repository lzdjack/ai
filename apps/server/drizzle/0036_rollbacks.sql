ALTER TABLE "flow_instances" DROP CONSTRAINT "flow_instances_kind_check";--> statement-breakpoint
ALTER TABLE "rollbacks" ADD COLUMN "repo_id" uuid NOT NULL;--> statement-breakpoint
ALTER TABLE "rollbacks" ADD COLUMN "status" text DEFAULT 'queued' NOT NULL;--> statement-breakpoint
ALTER TABLE "rollbacks" ADD COLUMN "failure" text;--> statement-breakpoint
ALTER TABLE "rollbacks" ADD COLUMN "error_raw" text;--> statement-breakpoint
ALTER TABLE "rollbacks" ADD COLUMN "method" text;--> statement-breakpoint
ALTER TABLE "rollbacks" ADD COLUMN "command" text;--> statement-breakpoint
ALTER TABLE "rollbacks" ADD COLUMN "reason" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "rollbacks" ADD COLUMN "request_key" text;--> statement-breakpoint
ALTER TABLE "rollbacks" ADD COLUMN "flow_instance_id" uuid;--> statement-breakpoint
ALTER TABLE "rollbacks" ADD COLUMN "scope_repo_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL;--> statement-breakpoint
ALTER TABLE "rollbacks" ADD COLUMN "paused_releases" text[] DEFAULT '{}'::text[] NOT NULL;--> statement-breakpoint
ALTER TABLE "rollbacks" ADD COLUMN "started_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "rollbacks" ADD COLUMN "finished_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "rollbacks" ADD CONSTRAINT "rollbacks_repo_fk" FOREIGN KEY ("workspace_id","repo_id") REFERENCES "public"."repos"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "rollbacks_open_key" ON "rollbacks" USING btree ("repo_id","environment_id") WHERE status in ('queued', 'running');--> statement-breakpoint
CREATE UNIQUE INDEX "rollbacks_request_key" ON "rollbacks" USING btree ("workspace_id","operator_id","request_key");--> statement-breakpoint
ALTER TABLE "flow_instances" ADD CONSTRAINT "flow_instances_kind_check" CHECK (kind in ('round', 'delivery', 'bundle', 'eval', 'trial_build', 'health_check', 'rollback'));--> statement-breakpoint
ALTER TABLE "rollbacks" ADD CONSTRAINT "rollbacks_status_check" CHECK (status in ('queued', 'running', 'done', 'failed', 'interrupted', 'cancelled'));