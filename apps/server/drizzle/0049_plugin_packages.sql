CREATE TABLE "plugin_packages" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"module_id" text NOT NULL,
	"kind" text NOT NULL,
	"owner_workspace_id" uuid NOT NULL,
	"owner_user_id" uuid,
	"visibility" text DEFAULT 'self' NOT NULL,
	"share_user_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"share_department_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"version" text NOT NULL,
	"rev" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "plugin_packages_kind_check" CHECK (kind in ('mcp', 'yaml')),
	CONSTRAINT "plugin_packages_visibility_check" CHECK (visibility in ('self', 'people', 'workspace', 'public'))
);
--> statement-breakpoint
CREATE TABLE "plugin_versions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"package_id" uuid NOT NULL,
	"version" text NOT NULL,
	"source" text,
	"spec" jsonb NOT NULL,
	"place" text DEFAULT 'both' NOT NULL,
	"manifest_json" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "plugin_versions_key" UNIQUE("package_id","version"),
	CONSTRAINT "plugin_versions_place_check" CHECK (place in ('both', 'flow', 'ticket'))
);
--> statement-breakpoint
ALTER TABLE "plugin_packages" ADD CONSTRAINT "plugin_packages_owner_workspace_id_workspaces_id_fk" FOREIGN KEY ("owner_workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "plugin_packages" ADD CONSTRAINT "plugin_packages_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "plugin_versions" ADD CONSTRAINT "plugin_versions_package_id_plugin_packages_id_fk" FOREIGN KEY ("package_id") REFERENCES "public"."plugin_packages"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "plugin_packages_module_key" ON "plugin_packages" USING btree ("module_id");--> statement-breakpoint
CREATE INDEX "plugin_packages_owner_idx" ON "plugin_packages" USING btree ("owner_workspace_id");--> statement-breakpoint
CREATE INDEX "plugin_packages_public_idx" ON "plugin_packages" USING btree ("visibility") WHERE visibility = 'public' and deleted_at is null;--> statement-breakpoint
-- M2v-2 (docs/06 §12.6): every workspace's own plugin becomes a package seen by its whole workspace
-- (visibility workspace), with the one version it had; its maker is who created it in the operation
-- log. A move of data, not a business edit: FORCE RLS is lifted for the copy (the owner then reads every
-- workspace) and the repeatable security.sql, applied right after the migrations, puts it back.
alter table custom_plugins no force row level security;--> statement-breakpoint
alter table events no force row level security;--> statement-breakpoint
insert into plugin_packages (module_id, kind, owner_workspace_id, owner_user_id, visibility, version, created_at, updated_at, deleted_at)
select c.module_id, c.kind, c.workspace_id,
  (select e.actor_user_id from events e
    where e.workspace_id = c.workspace_id and e.entity_type = 'custom_plugins'
      and e.entity_id = c.id and e.action_kind = 'create'
    order by e.created_at limit 1),
  'workspace', c.manifest_json->>'version', c.created_at, c.updated_at, c.deleted_at
from custom_plugins c;--> statement-breakpoint
insert into plugin_versions (package_id, version, source, spec, place, manifest_json, created_at)
select p.id, c.manifest_json->>'version', c.source, c.spec, c.place, c.manifest_json, c.updated_at
from custom_plugins c join plugin_packages p on p.module_id = c.module_id;
--> statement-breakpoint
-- Making a plugin took core:plugins:manage until now and takes core:plugins:create from here on: a role
-- of a team's own that could make plugins keeps that (the built-in ones get it from app_role_permissions).
drop trigger if exists cc_audit_probe on roles;--> statement-breakpoint
update roles set permissions = array_append(permissions, 'core:plugins:create')
where not is_builtin and 'core:plugins:manage' = any(permissions)
  and not 'core:plugins:create' = any(permissions);
