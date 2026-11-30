CREATE TABLE "assistant_actions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"message_id" uuid NOT NULL,
	"block_id" varchar(64) NOT NULL,
	"tool_call_id" text NOT NULL,
	"actor_user_id" uuid NOT NULL,
	"action_type" text NOT NULL,
	"target_id" uuid,
	"items" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"token_hash" text NOT NULL,
	"state_digest" text NOT NULL,
	"resume_mode" text DEFAULT 'silent' NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"op_id" uuid NOT NULL,
	"executed_by" uuid,
	"executed_at" timestamp with time zone,
	"expires_at" timestamp with time zone NOT NULL,
	"rev" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "assistant_actions_ws_id_key" UNIQUE("workspace_id","id"),
	CONSTRAINT "assistant_actions_type_check" CHECK (action_type in ('review_reject')),
	CONSTRAINT "assistant_actions_status_check" CHECK (status in ('pending', 'executed', 'partial_failed', 'expired', 'cancelled')),
	CONSTRAINT "assistant_actions_resume_check" CHECK (resume_mode in ('silent', 'continue'))
);
--> statement-breakpoint
ALTER TABLE "assistant_actions" ADD CONSTRAINT "assistant_actions_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assistant_actions" ADD CONSTRAINT "assistant_actions_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assistant_actions" ADD CONSTRAINT "assistant_actions_executed_by_users_id_fk" FOREIGN KEY ("executed_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assistant_actions" ADD CONSTRAINT "assistant_actions_message_fk" FOREIGN KEY ("workspace_id","message_id") REFERENCES "public"."assistant_messages"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "assistant_actions_message_key" ON "assistant_actions" USING btree ("message_id");--> statement-breakpoint
CREATE UNIQUE INDEX "assistant_actions_token_key" ON "assistant_actions" USING btree ("token_hash");--> statement-breakpoint
CREATE INDEX "assistant_actions_actor_idx" ON "assistant_actions" USING btree ("actor_user_id","status");