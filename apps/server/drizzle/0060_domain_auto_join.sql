CREATE TABLE "workspace_domain_joins" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"domain_id" uuid NOT NULL,
	"status" text NOT NULL,
	"decided_by" uuid,
	"decided_at" timestamp with time zone,
	"rev" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "workspace_domain_joins_ws_id_key" UNIQUE("workspace_id","id"),
	CONSTRAINT "workspace_domain_joins_status_check" CHECK (status in ('joined', 'pending', 'rejected', 'withdrawn', 'expired'))
);
--> statement-breakpoint
ALTER TABLE "workspace_domains" ADD COLUMN "auto_join" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "workspace_domains" ADD COLUMN "join_mode" text DEFAULT 'direct' NOT NULL;--> statement-breakpoint
ALTER TABLE "workspace_domains" ADD COLUMN "join_role_id" uuid;--> statement-breakpoint
ALTER TABLE "workspace_domains" ADD COLUMN "join_org_unit_id" uuid;--> statement-breakpoint
ALTER TABLE "workspace_domain_joins" ADD CONSTRAINT "workspace_domain_joins_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workspace_domain_joins" ADD CONSTRAINT "workspace_domain_joins_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workspace_domain_joins" ADD CONSTRAINT "workspace_domain_joins_decided_by_users_id_fk" FOREIGN KEY ("decided_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workspace_domain_joins" ADD CONSTRAINT "workspace_domain_joins_domain_fk" FOREIGN KEY ("workspace_id","domain_id") REFERENCES "public"."workspace_domains"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "workspace_domain_joins_pending_key" ON "workspace_domain_joins" USING btree ("workspace_id","user_id") WHERE status = 'pending' and deleted_at is null;--> statement-breakpoint
CREATE INDEX "workspace_domain_joins_user_idx" ON "workspace_domain_joins" USING btree ("user_id","created_at");--> statement-breakpoint
ALTER TABLE "workspace_domains" ADD CONSTRAINT "workspace_domains_join_role_fk" FOREIGN KEY ("workspace_id","join_role_id") REFERENCES "public"."roles"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workspace_domains" ADD CONSTRAINT "workspace_domains_join_org_unit_fk" FOREIGN KEY ("workspace_id","join_org_unit_id") REFERENCES "public"."org_units"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workspace_domains" ADD CONSTRAINT "workspace_domains_join_mode_check" CHECK (join_mode in ('direct', 'approve'));