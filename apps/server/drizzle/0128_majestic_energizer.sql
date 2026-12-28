CREATE TABLE "access_keys" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"name" text NOT NULL,
	"use" text NOT NULL,
	"token_hash" text NOT NULL,
	"tail" text NOT NULL,
	"allowed" text[],
	"no_ask" text[] DEFAULT '{}'::text[] NOT NULL,
	"use_memory" boolean DEFAULT false NOT NULL,
	"can_confirm" boolean DEFAULT false NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"last_used_at" timestamp with time zone,
	"per_minute" integer NOT NULL,
	"per_day" integer NOT NULL,
	"rev" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "access_keys_tokenHash_unique" UNIQUE("token_hash"),
	CONSTRAINT "access_keys_ws_id_key" UNIQUE("workspace_id","id"),
	CONSTRAINT "access_keys_use_check" CHECK (use in ('me', 'my_ai', 'others')),
	CONSTRAINT "access_keys_others_check" CHECK (use <> 'others' or allowed is not null),
	CONSTRAINT "access_keys_my_ai_check" CHECK (use = 'my_ai' or (no_ask = '{}' and not use_memory)),
	CONSTRAINT "access_keys_confirm_check" CHECK (use = 'me' or not can_confirm)
);
--> statement-breakpoint
ALTER TABLE "ai_approvals" DROP CONSTRAINT "ai_approvals_decided_via_check";--> statement-breakpoint
ALTER TABLE "ai_inbox" DROP CONSTRAINT "ai_inbox_channel_check";--> statement-breakpoint
ALTER TABLE "action_runs" DROP CONSTRAINT "action_runs_said_via_check";--> statement-breakpoint
ALTER TABLE "action_runs" DROP CONSTRAINT "action_runs_confirmed_via_check";--> statement-breakpoint
ALTER TABLE "ws_tickets" ADD COLUMN "access_key_id" uuid;--> statement-breakpoint
ALTER TABLE "ai_blocked_actions" ADD COLUMN "fields" jsonb;--> statement-breakpoint
ALTER TABLE "ai_blocked_actions" ADD COLUMN "released_via" text;--> statement-breakpoint
ALTER TABLE "ai_sessions" ADD COLUMN "access_key_id" uuid;--> statement-breakpoint
ALTER TABLE "ai_sessions" ADD COLUMN "show" text;--> statement-breakpoint
ALTER TABLE "action_runs" ADD COLUMN "access_key" jsonb;--> statement-breakpoint
ALTER TABLE "access_keys" ADD CONSTRAINT "access_keys_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "access_keys" ADD CONSTRAINT "access_keys_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "access_keys_user_idx" ON "access_keys" USING btree ("workspace_id","user_id");--> statement-breakpoint
ALTER TABLE "ai_sessions" ADD CONSTRAINT "ai_sessions_access_key_fk" FOREIGN KEY ("workspace_id","access_key_id") REFERENCES "public"."access_keys"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ai_sessions_access_key_idx" ON "ai_sessions" USING btree ("workspace_id","access_key_id") WHERE access_key_id is not null;--> statement-breakpoint
ALTER TABLE "ai_approvals" ADD CONSTRAINT "ai_approvals_decided_via_check" CHECK (decided_via in ('pc', 'mobile', 'sdk', 'auto_review', 'rule'));--> statement-breakpoint
ALTER TABLE "ai_blocked_actions" ADD CONSTRAINT "ai_blocked_actions_via_check" CHECK (released_via in ('pc', 'mobile'));--> statement-breakpoint
ALTER TABLE "ai_inbox" ADD CONSTRAINT "ai_inbox_channel_check" CHECK (channel in ('app', 'pc', 'mobile', 'sdk'));--> statement-breakpoint
ALTER TABLE "ai_sessions" ADD CONSTRAINT "ai_sessions_show_check" CHECK (show in ('text', 'voice'));--> statement-breakpoint
ALTER TABLE "action_runs" ADD CONSTRAINT "action_runs_said_via_check" CHECK (said_via in ('pc', 'mobile', 'sdk'));--> statement-breakpoint
ALTER TABLE "action_runs" ADD CONSTRAINT "action_runs_confirmed_via_check" CHECK (confirmed_via in ('pc', 'mobile', 'sdk'));