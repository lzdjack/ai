CREATE TABLE "action_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"action" text NOT NULL,
	"run_key" text NOT NULL,
	"args_digest" text NOT NULL,
	"user_id" uuid NOT NULL,
	"project_id" uuid,
	"target_type" text NOT NULL,
	"target_id" uuid NOT NULL,
	"client_source" text NOT NULL,
	"said_via" text,
	"confirmed_by" uuid,
	"confirmed_via" text,
	"session_id" uuid,
	"entry_id" bigint,
	"result" jsonb NOT NULL,
	"took_ms" integer NOT NULL,
	"rev" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "action_runs_ws_id_key" UNIQUE("workspace_id","id"),
	CONSTRAINT "action_runs_key" UNIQUE("workspace_id","user_id","run_key"),
	CONSTRAINT "action_runs_client_source_check" CHECK (client_source in ('pc_ui', 'mobile_ui', 'ai', 'api', 'system_sync')),
	CONSTRAINT "action_runs_said_via_check" CHECK (said_via in ('pc', 'mobile')),
	CONSTRAINT "action_runs_confirmed_via_check" CHECK (confirmed_via in ('pc', 'mobile')),
	CONSTRAINT "action_runs_confirmed_check" CHECK ((confirmed_by is null) = (confirmed_via is null)),
	CONSTRAINT "action_runs_said_check" CHECK ((session_id is null) = (entry_id is null))
);
--> statement-breakpoint
ALTER TABLE "ai_inbox" DROP CONSTRAINT "ai_inbox_channel_check";--> statement-breakpoint
ALTER TABLE "refresh_tokens" ADD COLUMN "client" text DEFAULT 'pc' NOT NULL;--> statement-breakpoint
ALTER TABLE "action_runs" ADD CONSTRAINT "action_runs_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "action_runs" ADD CONSTRAINT "action_runs_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "action_runs" ADD CONSTRAINT "action_runs_confirmed_by_users_id_fk" FOREIGN KEY ("confirmed_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "action_runs" ADD CONSTRAINT "action_runs_project_fk" FOREIGN KEY ("workspace_id","project_id") REFERENCES "public"."projects"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "action_runs_target_idx" ON "action_runs" USING btree ("workspace_id","target_type","target_id");--> statement-breakpoint
ALTER TABLE "refresh_tokens" ADD CONSTRAINT "refresh_tokens_client_check" CHECK (client in ('pc', 'mobile'));--> statement-breakpoint
ALTER TABLE "ai_inbox" ADD CONSTRAINT "ai_inbox_channel_check" CHECK (channel in ('app', 'pc', 'mobile'));