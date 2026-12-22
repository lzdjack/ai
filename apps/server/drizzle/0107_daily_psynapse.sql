ALTER TABLE "repo_targets" ADD COLUMN "test_reviewers" jsonb DEFAULT '{"type":"assignee"}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "repo_targets" ADD COLUMN "main_reviewers" jsonb DEFAULT '{"type":"assignee"}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "repo_targets" ADD COLUMN "test_deployers" jsonb DEFAULT '{"type":"assignee"}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "repo_targets" ADD COLUMN "prod_deployers" jsonb DEFAULT '{"type":"anyone"}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "repo_targets" ADD COLUMN "retest_policy" jsonb DEFAULT '{"type":"reporter"}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "release_configs" ADD COLUMN "deleted_by" uuid;--> statement-breakpoint
ALTER TABLE "release_configs" ADD COLUMN "delete_reason" text;--> statement-breakpoint
ALTER TABLE "release_configs" ADD COLUMN "delete_batch_id" uuid;--> statement-breakpoint
ALTER TABLE "release_configs" ADD CONSTRAINT "release_configs_deleted_by_users_id_fk" FOREIGN KEY ("deleted_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "release_configs" DROP COLUMN "test_branch_reviewers";--> statement-breakpoint
ALTER TABLE "release_configs" DROP COLUMN "main_branch_reviewers";--> statement-breakpoint
ALTER TABLE "release_configs" DROP COLUMN "env_deployer_rules";--> statement-breakpoint
ALTER TABLE "release_configs" DROP COLUMN "retest_policy";