CREATE TABLE "organizations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"rev" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "devices" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"platform" text NOT NULL,
	"push_channel" text,
	"push_token" text,
	"last_seen_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "devices_platform_check" CHECK (platform in ('mac', 'windows', 'ios', 'android')),
	CONSTRAINT "devices_push_channel_check" CHECK (push_channel in ('apns', 'fcm', 'vendor_push_proxy', 'webhook'))
);
--> statement-breakpoint
CREATE TABLE "user_auth_methods" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"provider" varchar(64) NOT NULL,
	"subject" text NOT NULL,
	"tenant_key" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "recovery_keys" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"scope" text NOT NULL,
	"owner_user_id" uuid,
	"public_key" text NOT NULL,
	"encrypted_private_key" text,
	"rev" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "recovery_keys_ws_id_key" UNIQUE("workspace_id","id"),
	CONSTRAINT "recovery_keys_scope_check" CHECK (scope in ('user_recovery', 'workspace_recovery'))
);
--> statement-breakpoint
CREATE TABLE "rollbacks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"environment_id" uuid NOT NULL,
	"target_ref" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"before_snapshot" jsonb,
	"target_snapshot" jsonb,
	"rolled_back_commit" text,
	"operator_id" uuid,
	"confirm_env_code" text,
	"verification" jsonb,
	"ticket_id" uuid,
	"text_snapshot" text,
	"rev" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "rollbacks_ws_id_key" UNIQUE("workspace_id","id")
);
--> statement-breakpoint
CREATE TABLE "module_configs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"deleted_by" uuid,
	"delete_reason" text,
	"delete_batch_id" uuid,
	"module_id" text NOT NULL,
	"scope" text NOT NULL,
	"scope_id" uuid,
	"config_json" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"secret_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"rev" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "module_configs_ws_id_key" UNIQUE("workspace_id","id"),
	CONSTRAINT "module_configs_scope_check" CHECK (scope in ('workspace', 'project', 'user'))
);
--> statement-breakpoint
ALTER TABLE "node_runs" ADD COLUMN "role" text;--> statement-breakpoint
ALTER TABLE "node_runs" ADD COLUMN "candidate_group_id" uuid;--> statement-breakpoint
ALTER TABLE "node_runs" ADD COLUMN "isolation_tier" text;--> statement-breakpoint
ALTER TABLE "repos" ADD COLUMN "atlas_snapshot_key" text;--> statement-breakpoint
ALTER TABLE "rounds" ADD COLUMN "stale_reason" text;--> statement-breakpoint
ALTER TABLE "rounds" ADD COLUMN "source_lang" varchar(16);--> statement-breakpoint
ALTER TABLE "rounds" ADD COLUMN "contract_snapshot" jsonb;--> statement-breakpoint
ALTER TABLE "tickets" ADD COLUMN "kind" text DEFAULT 'bug' NOT NULL;--> statement-breakpoint
ALTER TABLE "tickets" ADD COLUMN "context_meta" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "tickets" ADD COLUMN "parent_ref_type" varchar(32);--> statement-breakpoint
ALTER TABLE "tickets" ADD COLUMN "parent_ref_id" uuid;--> statement-breakpoint
ALTER TABLE "verify_runs" ADD COLUMN "isolation_tier" text;--> statement-breakpoint
ALTER TABLE "verify_runs" ADD COLUMN "attestation" jsonb;--> statement-breakpoint
ALTER TABLE "release_tasks" ADD COLUMN "bundle_id" uuid;--> statement-breakpoint
ALTER TABLE "assistant_messages" ADD COLUMN "visibility_scope" text DEFAULT 'project_only' NOT NULL;--> statement-breakpoint
ALTER TABLE "bot_questions" ADD COLUMN "visibility_scope" text DEFAULT 'project_only' NOT NULL;--> statement-breakpoint
ALTER TABLE "devices" ADD CONSTRAINT "devices_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_auth_methods" ADD CONSTRAINT "user_auth_methods_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recovery_keys" ADD CONSTRAINT "recovery_keys_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recovery_keys" ADD CONSTRAINT "recovery_keys_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rollbacks" ADD CONSTRAINT "rollbacks_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rollbacks" ADD CONSTRAINT "rollbacks_operator_id_users_id_fk" FOREIGN KEY ("operator_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rollbacks" ADD CONSTRAINT "rollbacks_project_fk" FOREIGN KEY ("workspace_id","project_id") REFERENCES "public"."projects"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rollbacks" ADD CONSTRAINT "rollbacks_env_fk" FOREIGN KEY ("workspace_id","environment_id") REFERENCES "public"."environments"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rollbacks" ADD CONSTRAINT "rollbacks_ticket_fk" FOREIGN KEY ("workspace_id","ticket_id") REFERENCES "public"."tickets"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "module_configs" ADD CONSTRAINT "module_configs_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "module_configs" ADD CONSTRAINT "module_configs_deleted_by_users_id_fk" FOREIGN KEY ("deleted_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "devices_user_idx" ON "devices" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "rollbacks_env_idx" ON "rollbacks" USING btree ("environment_id","created_at");--> statement-breakpoint
ALTER TABLE "workspaces" ADD CONSTRAINT "workspaces_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "repos_local_path_key" ON "repos" USING btree ("workspace_id","local_path") WHERE source_type = 'local' and deleted_at is null;--> statement-breakpoint
CREATE INDEX "tickets_parent_idx" ON "tickets" USING btree ("workspace_id","parent_ref_type","parent_ref_id") WHERE parent_ref_id is not null;--> statement-breakpoint
CREATE INDEX "release_tasks_bundle_idx" ON "release_tasks" USING btree ("workspace_id","bundle_id") WHERE bundle_id is not null;