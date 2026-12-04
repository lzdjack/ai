CREATE TABLE "workspace_domains" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"domain" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"token" text NOT NULL,
	"verified_at" timestamp with time zone,
	"checked_at" timestamp with time zone,
	"last_error" text,
	"rev" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "workspace_domains_ws_id_key" UNIQUE("workspace_id","id"),
	CONSTRAINT "workspace_domains_status_check" CHECK (status in ('pending', 'verified', 'failed')),
	CONSTRAINT "workspace_domains_error_check" CHECK (last_error in ('not_found', 'mismatch', 'dns_error'))
);
--> statement-breakpoint
ALTER TABLE "workspace_domains" ADD CONSTRAINT "workspace_domains_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "workspace_domains_ws_domain_key" ON "workspace_domains" USING btree ("workspace_id","domain") WHERE deleted_at is null;--> statement-breakpoint
CREATE UNIQUE INDEX "workspace_domains_verified_key" ON "workspace_domains" USING btree ("domain") WHERE deleted_at is null and status = 'verified';