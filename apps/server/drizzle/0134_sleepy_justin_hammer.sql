ALTER TABLE "change_stream" ADD COLUMN "by_ai" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "ai_settings" ADD COLUMN "backup_model" text;--> statement-breakpoint
ALTER TABLE "ai_settings" ADD COLUMN "backup_api" text;--> statement-breakpoint
ALTER TABLE "ai_settings" ADD COLUMN "backup_base_url" text;--> statement-breakpoint
ALTER TABLE "ai_settings" ADD COLUMN "backup_secret_id" uuid;--> statement-breakpoint
ALTER TABLE "ai_settings" ADD COLUMN "down_models" jsonb;--> statement-breakpoint
ALTER TABLE "ai_settings" ADD COLUMN "examined_models" jsonb;--> statement-breakpoint
ALTER TABLE "ai_approvals" ADD COLUMN "unexamined" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "ai_durable_sessions" ADD COLUMN "models" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "ai_settings" ADD CONSTRAINT "ai_settings_backup_secret_fk" FOREIGN KEY ("workspace_id","backup_secret_id") REFERENCES "public"."secret_items"("workspace_id","id") ON DELETE no action ON UPDATE no action;