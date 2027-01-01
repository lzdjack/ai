CREATE TABLE "ai_opened_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"session_id" uuid NOT NULL,
	"ref_type" text NOT NULL,
	"ref_id" uuid NOT NULL,
	"state" text DEFAULT 'working' NOT NULL,
	"mark" integer DEFAULT 0 NOT NULL,
	"reported_at" timestamp with time zone,
	"closed_at" timestamp with time zone,
	"rev" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "ai_opened_items_ws_id_key" UNIQUE("workspace_id","id"),
	CONSTRAINT "ai_opened_items_key" UNIQUE("workspace_id","session_id","ref_type","ref_id"),
	CONSTRAINT "ai_opened_items_ref_type_check" CHECK (ref_type in ('task', 'request')),
	CONSTRAINT "ai_opened_items_state_check" CHECK (state in ('working', 'asking', 'stuck', 'ready', 'approved', 'done', 'dropped'))
);
--> statement-breakpoint
ALTER TABLE "ai_opened_items" ADD CONSTRAINT "ai_opened_items_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_opened_items" ADD CONSTRAINT "ai_opened_items_session_fk" FOREIGN KEY ("workspace_id","session_id") REFERENCES "public"."ai_sessions"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ai_opened_items_open_idx" ON "ai_opened_items" USING btree ("workspace_id","session_id") WHERE closed_at is null;