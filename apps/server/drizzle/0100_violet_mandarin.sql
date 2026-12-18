CREATE TABLE "ui_layout_drafts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"spec" jsonb NOT NULL,
	"note" varchar(80) DEFAULT '' NOT NULL,
	"skill_id" uuid,
	"skill_version_no" integer,
	"user_id" uuid NOT NULL,
	"slot" text NOT NULL,
	"base_version_no" integer,
	"rev" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "ui_layout_drafts_ws_id_key" UNIQUE("workspace_id","id")
);
--> statement-breakpoint
CREATE TABLE "ui_layout_versions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"spec" jsonb NOT NULL,
	"note" varchar(80) DEFAULT '' NOT NULL,
	"skill_id" uuid,
	"skill_version_no" integer,
	"layout_id" uuid NOT NULL,
	"version_no" integer NOT NULL,
	"spec_format" integer NOT NULL,
	"origin" text NOT NULL,
	"reverted_from" integer,
	"created_by" uuid NOT NULL,
	"rev" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "ui_layout_versions_ws_id_key" UNIQUE("workspace_id","id"),
	CONSTRAINT "ui_layout_versions_no_key" UNIQUE("layout_id","version_no"),
	CONSTRAINT "ui_layout_versions_origin_check" CHECK (origin in ('editor', 'ai_draft', 'revert'))
);
--> statement-breakpoint
CREATE TABLE "ui_layouts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"deleted_by" uuid,
	"delete_reason" text,
	"delete_batch_id" uuid,
	"slot" text NOT NULL,
	"current_version_no" integer NOT NULL,
	"rev" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "ui_layouts_ws_id_key" UNIQUE("workspace_id","id"),
	CONSTRAINT "ui_layouts_slot_check" CHECK (slot in ('board', 'ticket_side', 'ai_side'))
);
--> statement-breakpoint
ALTER TABLE "skills" DROP CONSTRAINT "skills_kind_check";--> statement-breakpoint
ALTER TABLE "ui_layout_drafts" ADD CONSTRAINT "ui_layout_drafts_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ui_layout_drafts" ADD CONSTRAINT "ui_layout_drafts_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ui_layout_versions" ADD CONSTRAINT "ui_layout_versions_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ui_layout_versions" ADD CONSTRAINT "ui_layout_versions_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ui_layout_versions" ADD CONSTRAINT "ui_layout_versions_layout_fk" FOREIGN KEY ("workspace_id","layout_id") REFERENCES "public"."ui_layouts"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ui_layouts" ADD CONSTRAINT "ui_layouts_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ui_layouts" ADD CONSTRAINT "ui_layouts_deleted_by_users_id_fk" FOREIGN KEY ("deleted_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "ui_layouts_slot_key" ON "ui_layouts" USING btree ("workspace_id","slot") WHERE deleted_at is null;--> statement-breakpoint
ALTER TABLE "skills" ADD CONSTRAINT "skills_kind_check" CHECK (kind in ('coding', 'verify', 'card', 'layout'));