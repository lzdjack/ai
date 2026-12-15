CREATE TABLE "ai_egress_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"env_id" uuid NOT NULL,
	"computer_kind" text NOT NULL,
	"method" text NOT NULL,
	"host" text NOT NULL,
	"path" text NOT NULL,
	"outcome" text NOT NULL,
	"reason" text,
	"rule_id" uuid,
	"rev" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "ai_egress_events_ws_id_key" UNIQUE("workspace_id","id"),
	CONSTRAINT "ai_egress_events_outcome_check" CHECK (outcome in ('secret', 'blocked'))
);
--> statement-breakpoint
ALTER TABLE "ai_settings" ADD COLUMN "egress" jsonb;--> statement-breakpoint
ALTER TABLE "ai_egress_events" ADD CONSTRAINT "ai_egress_events_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_egress_events" ADD CONSTRAINT "ai_egress_events_env_fk" FOREIGN KEY ("workspace_id","env_id") REFERENCES "public"."ai_environments"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ai_egress_events_recent_idx" ON "ai_egress_events" USING btree ("workspace_id","created_at");