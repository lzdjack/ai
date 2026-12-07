ALTER TABLE "plugin_packages" DROP CONSTRAINT "plugin_packages_kind_check";--> statement-breakpoint
ALTER TABLE "plugin_packages" ALTER COLUMN "owner_workspace_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "plugin_versions" ALTER COLUMN "manifest_json" SET DATA TYPE json;--> statement-breakpoint
ALTER TABLE "workspace_modules" ALTER COLUMN "manifest_json" SET DATA TYPE json;--> statement-breakpoint
ALTER TABLE "plugin_packages" ADD CONSTRAINT "plugin_packages_preset_check" CHECK (owner_workspace_id is not null or (visibility = 'public' and market_id is null));--> statement-breakpoint
ALTER TABLE "plugin_packages" ADD CONSTRAINT "plugin_packages_kind_check" CHECK (kind in ('mcp', 'yaml', 'declarative'));