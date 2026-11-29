CREATE TABLE "ai_settings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"api" text,
	"base_url" text,
	"model" text,
	"fast_model" text,
	"secret_id" uuid,
	"model_pricing_override" jsonb,
	"prompt" text DEFAULT '' NOT NULL,
	"browser_repro" boolean DEFAULT true NOT NULL,
	"stop_rules" jsonb,
	"limits" jsonb,
	"last_try" jsonb,
	"rev" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "ai_settings_ws_id_key" UNIQUE("workspace_id","id"),
	CONSTRAINT "ai_settings_workspace_key" UNIQUE("workspace_id")
);
--> statement-breakpoint
ALTER TABLE "runners" ADD COLUMN "host" jsonb;--> statement-breakpoint
ALTER TABLE "ai_settings" ADD CONSTRAINT "ai_settings_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_settings" ADD CONSTRAINT "ai_settings_secret_fk" FOREIGN KEY ("workspace_id","secret_id") REFERENCES "public"."secret_items"("workspace_id","id") ON DELETE no action ON UPDATE no action;