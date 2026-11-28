CREATE TABLE "operation_reverts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"target_event_id" uuid NOT NULL,
	"revert_event_id" uuid NOT NULL,
	"reverted_by" uuid,
	"idempotency_key" text NOT NULL,
	"rev" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "operation_reverts_ws_id_key" UNIQUE("workspace_id","id"),
	CONSTRAINT "operation_reverts_revert_key" UNIQUE("revert_event_id")
);
--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "deleted_by" uuid;--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "delete_reason" text;--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "delete_batch_id" uuid;--> statement-breakpoint
ALTER TABLE "connectors" ADD COLUMN "deleted_by" uuid;--> statement-breakpoint
ALTER TABLE "connectors" ADD COLUMN "delete_reason" text;--> statement-breakpoint
ALTER TABLE "connectors" ADD COLUMN "delete_batch_id" uuid;--> statement-breakpoint
ALTER TABLE "repo_targets" ADD COLUMN "deleted_by" uuid;--> statement-breakpoint
ALTER TABLE "repo_targets" ADD COLUMN "delete_reason" text;--> statement-breakpoint
ALTER TABLE "repo_targets" ADD COLUMN "delete_batch_id" uuid;--> statement-breakpoint
ALTER TABLE "repos" ADD COLUMN "deleted_by" uuid;--> statement-breakpoint
ALTER TABLE "repos" ADD COLUMN "delete_reason" text;--> statement-breakpoint
ALTER TABLE "repos" ADD COLUMN "delete_batch_id" uuid;--> statement-breakpoint
ALTER TABLE "env_accounts" ADD COLUMN "deleted_by" uuid;--> statement-breakpoint
ALTER TABLE "env_accounts" ADD COLUMN "delete_reason" text;--> statement-breakpoint
ALTER TABLE "env_accounts" ADD COLUMN "delete_batch_id" uuid;--> statement-breakpoint
ALTER TABLE "environments" ADD COLUMN "deleted_by" uuid;--> statement-breakpoint
ALTER TABLE "environments" ADD COLUMN "delete_reason" text;--> statement-breakpoint
ALTER TABLE "environments" ADD COLUMN "delete_batch_id" uuid;--> statement-breakpoint
ALTER TABLE "triggers" ADD COLUMN "deleted_by" uuid;--> statement-breakpoint
ALTER TABLE "triggers" ADD COLUMN "delete_reason" text;--> statement-breakpoint
ALTER TABLE "triggers" ADD COLUMN "delete_batch_id" uuid;--> statement-breakpoint
ALTER TABLE "workflow_templates" ADD COLUMN "deleted_by" uuid;--> statement-breakpoint
ALTER TABLE "workflow_templates" ADD COLUMN "delete_reason" text;--> statement-breakpoint
ALTER TABLE "workflow_templates" ADD COLUMN "delete_batch_id" uuid;--> statement-breakpoint
ALTER TABLE "skills" ADD COLUMN "deleted_by" uuid;--> statement-breakpoint
ALTER TABLE "skills" ADD COLUMN "delete_reason" text;--> statement-breakpoint
ALTER TABLE "skills" ADD COLUMN "delete_batch_id" uuid;--> statement-breakpoint
ALTER TABLE "operation_reverts" ADD CONSTRAINT "operation_reverts_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "operation_reverts" ADD CONSTRAINT "operation_reverts_reverted_by_users_id_fk" FOREIGN KEY ("reverted_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "operation_reverts_target_key" ON "operation_reverts" USING btree ("workspace_id","target_event_id");--> statement-breakpoint
ALTER TABLE "projects" ADD CONSTRAINT "projects_deleted_by_users_id_fk" FOREIGN KEY ("deleted_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "connectors" ADD CONSTRAINT "connectors_deleted_by_users_id_fk" FOREIGN KEY ("deleted_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "repo_targets" ADD CONSTRAINT "repo_targets_deleted_by_users_id_fk" FOREIGN KEY ("deleted_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "repos" ADD CONSTRAINT "repos_deleted_by_users_id_fk" FOREIGN KEY ("deleted_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "env_accounts" ADD CONSTRAINT "env_accounts_deleted_by_users_id_fk" FOREIGN KEY ("deleted_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "environments" ADD CONSTRAINT "environments_deleted_by_users_id_fk" FOREIGN KEY ("deleted_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "triggers" ADD CONSTRAINT "triggers_deleted_by_users_id_fk" FOREIGN KEY ("deleted_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workflow_templates" ADD CONSTRAINT "workflow_templates_deleted_by_users_id_fk" FOREIGN KEY ("deleted_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "skills" ADD CONSTRAINT "skills_deleted_by_users_id_fk" FOREIGN KEY ("deleted_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;