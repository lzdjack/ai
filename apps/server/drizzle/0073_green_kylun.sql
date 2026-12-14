CREATE TABLE "ai_allow_rules" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"owner_user_id" uuid NOT NULL,
	"tool_name" text NOT NULL,
	"action_digest" text NOT NULL,
	"action" text NOT NULL,
	"env_key" text,
	"approval_id" uuid NOT NULL,
	"revoked_at" timestamp with time zone,
	"revoked_by" uuid,
	"rev" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "ai_allow_rules_ws_id_key" UNIQUE("workspace_id","id")
);
--> statement-breakpoint
CREATE TABLE "ai_blocked_actions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"session_id" uuid NOT NULL,
	"call_key" text NOT NULL,
	"owner_user_id" uuid,
	"turn_id" bigint,
	"kind" text NOT NULL,
	"tool_name" text NOT NULL,
	"tier" text NOT NULL,
	"action_digest" text NOT NULL,
	"action" text NOT NULL,
	"detail" text NOT NULL,
	"reason" text NOT NULL,
	"released_by" uuid,
	"released_at" timestamp with time zone,
	"used_at" timestamp with time zone,
	"rev" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "ai_blocked_actions_ws_id_key" UNIQUE("workspace_id","id"),
	CONSTRAINT "ai_blocked_actions_call_key" UNIQUE("session_id","call_key"),
	CONSTRAINT "ai_blocked_actions_kind_check" CHECK (kind in ('capability', 'rule', 'auto_review', 'hard')),
	CONSTRAINT "ai_blocked_actions_tier_check" CHECK (tier in ('read', 'workspace', 'beyond', 'external_write', 'irreversible'))
);
--> statement-breakpoint
ALTER TABLE "ai_settings" ADD COLUMN "guard" jsonb;--> statement-breakpoint
ALTER TABLE "ai_approvals" ADD COLUMN "tool_name" text NOT NULL;--> statement-breakpoint
ALTER TABLE "ai_approvals" ADD COLUMN "tier" text NOT NULL;--> statement-breakpoint
ALTER TABLE "ai_approvals" ADD COLUMN "taint_sources" text[] DEFAULT '{}'::text[] NOT NULL;--> statement-breakpoint
ALTER TABLE "ai_approvals" ADD COLUMN "can_remember" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "ai_approvals" ADD COLUMN "review_failed" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "ai_sessions" ADD COLUMN "taint_turn" bigint;--> statement-breakpoint
ALTER TABLE "ai_sessions" ADD COLUMN "taint_sources" text[] DEFAULT '{}'::text[] NOT NULL;--> statement-breakpoint
ALTER TABLE "workspace_modules" ADD COLUMN "ai_tools" jsonb;--> statement-breakpoint
ALTER TABLE "ai_allow_rules" ADD CONSTRAINT "ai_allow_rules_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_allow_rules" ADD CONSTRAINT "ai_allow_rules_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_allow_rules" ADD CONSTRAINT "ai_allow_rules_revoked_by_users_id_fk" FOREIGN KEY ("revoked_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_blocked_actions" ADD CONSTRAINT "ai_blocked_actions_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_blocked_actions" ADD CONSTRAINT "ai_blocked_actions_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_blocked_actions" ADD CONSTRAINT "ai_blocked_actions_released_by_users_id_fk" FOREIGN KEY ("released_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_blocked_actions" ADD CONSTRAINT "ai_blocked_actions_session_fk" FOREIGN KEY ("workspace_id","session_id") REFERENCES "public"."ai_sessions"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "ai_allow_rules_key" ON "ai_allow_rules" USING btree ("workspace_id","owner_user_id","action_digest") WHERE revoked_at is null and deleted_at is null;--> statement-breakpoint
CREATE INDEX "ai_blocked_actions_recent_idx" ON "ai_blocked_actions" USING btree ("workspace_id","created_at");--> statement-breakpoint
ALTER TABLE "ai_durable_sessions" DROP COLUMN "tainted";--> statement-breakpoint
ALTER TABLE "ai_durable_sessions" DROP COLUMN "taint_sources";--> statement-breakpoint
ALTER TABLE "workspace_modules" DROP COLUMN "assistant_reads";--> statement-breakpoint
ALTER TABLE "ai_approvals" ADD CONSTRAINT "ai_approvals_tier_check" CHECK (tier in ('read', 'workspace', 'beyond', 'external_write', 'irreversible'));