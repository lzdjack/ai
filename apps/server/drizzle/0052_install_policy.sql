CREATE TABLE "module_user_installs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"module_id" text NOT NULL,
	"user_id" uuid NOT NULL,
	"rev" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "module_user_installs_ws_id_key" UNIQUE("workspace_id","id")
);
--> statement-breakpoint
ALTER TABLE "workspace_modules" ADD COLUMN "install_policy" jsonb DEFAULT '{"mode":"auto","role_ids":[],"department_ids":[]}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "module_user_installs" ADD CONSTRAINT "module_user_installs_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "module_user_installs" ADD CONSTRAINT "module_user_installs_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "module_user_installs_key" ON "module_user_installs" USING btree ("workspace_id","module_id","user_id") WHERE deleted_at is null;