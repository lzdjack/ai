CREATE TABLE "plugin_markets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"name" text NOT NULL,
	"url" text NOT NULL,
	"branch" text,
	"secret_id" uuid,
	"synced_at" timestamp with time zone,
	"synced_sha" text,
	"problems" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"created_by" uuid,
	"rev" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "plugin_markets_ws_id_key" UNIQUE("workspace_id","id")
);
--> statement-breakpoint
ALTER TABLE "plugin_packages" ADD COLUMN "verified_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "plugin_packages" ADD COLUMN "market_id" uuid;--> statement-breakpoint
ALTER TABLE "plugin_packages" ADD COLUMN "market_entry" text;--> statement-breakpoint
ALTER TABLE "plugin_markets" ADD CONSTRAINT "plugin_markets_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "plugin_markets" ADD CONSTRAINT "plugin_markets_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "plugin_markets" ADD CONSTRAINT "plugin_markets_secret_fk" FOREIGN KEY ("workspace_id","secret_id") REFERENCES "public"."secret_items"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "plugin_markets_url_key" ON "plugin_markets" USING btree ("workspace_id","url",coalesce(branch, '')) WHERE deleted_at is null;--> statement-breakpoint
CREATE UNIQUE INDEX "plugin_packages_market_entry_key" ON "plugin_packages" USING btree ("market_id","market_entry") WHERE market_id is not null;--> statement-breakpoint
ALTER TABLE "plugin_packages" ADD CONSTRAINT "plugin_packages_market_check" CHECK ((market_id is null) = (market_entry is null) and (market_id is null or visibility = 'workspace'));