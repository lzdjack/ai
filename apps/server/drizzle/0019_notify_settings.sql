CREATE TABLE "notify_settings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"timezone" text,
	"dnd_enabled" boolean DEFAULT false NOT NULL,
	"dnd_start" text DEFAULT '22:00' NOT NULL,
	"dnd_end" text DEFAULT '08:00' NOT NULL,
	"digest_hour" integer DEFAULT 18 NOT NULL,
	"digest_enabled" boolean DEFAULT true NOT NULL,
	"burst_window_sec" integer DEFAULT 300 NOT NULL,
	"kinds" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"rev" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "notify_settings_ws_id_key" UNIQUE("workspace_id","id"),
	CONSTRAINT "notify_settings_user_key" UNIQUE("workspace_id","user_id"),
	CONSTRAINT "notify_settings_digest_hour_check" CHECK (digest_hour between 0 and 23),
	CONSTRAINT "notify_settings_burst_window_check" CHECK (burst_window_sec between 60 and 3600)
);
--> statement-breakpoint
ALTER TABLE "notifications" ADD COLUMN "severity" text DEFAULT 'normal' NOT NULL;--> statement-breakpoint
ALTER TABLE "notifications" ADD COLUMN "push" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "notifications" ADD COLUMN "burst_key" text;--> statement-breakpoint
ALTER TABLE "notifications" ADD COLUMN "burst_head" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "notify_settings" ADD CONSTRAINT "notify_settings_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notify_settings" ADD CONSTRAINT "notify_settings_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "notifications_burst_head_key" ON "notifications" USING btree ("workspace_id","user_id","burst_key") WHERE burst_head;--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_severity_check" CHECK (severity in ('normal', 'critical'));