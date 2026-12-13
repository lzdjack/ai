CREATE TABLE "workspace_recovery_escrows" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"recovery_key_id" uuid NOT NULL,
	"holder_user_id" uuid NOT NULL,
	"encrypted_private_key" jsonb,
	"invited_by" uuid,
	"lost_at" timestamp with time zone,
	"rev" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "workspace_recovery_escrows_ws_id_key" UNIQUE("workspace_id","id"),
	CONSTRAINT "workspace_recovery_escrows_holder_key" UNIQUE("workspace_id","recovery_key_id","holder_user_id")
);
--> statement-breakpoint
ALTER TABLE "runner_keys" ADD COLUMN "workspace_key_id" uuid;--> statement-breakpoint
ALTER TABLE "runner_keys" ADD COLUMN "workspace_key_envelope" jsonb;--> statement-breakpoint
ALTER TABLE "runner_keys" ADD COLUMN "workspace_key_vouch" text;--> statement-breakpoint
ALTER TABLE "runner_keys" ADD COLUMN "workspace_key_granted_by" uuid;--> statement-breakpoint
ALTER TABLE "runner_keys" ADD COLUMN "workspace_key_granted_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "recovery_keys" ADD COLUMN "retired_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "secret_items" ADD COLUMN "protection" text DEFAULT 'platform' NOT NULL;--> statement-breakpoint
ALTER TABLE "secret_items" ADD COLUMN "recovery_key_id" uuid;--> statement-breakpoint
ALTER TABLE "workspace_recovery_escrows" ADD CONSTRAINT "workspace_recovery_escrows_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workspace_recovery_escrows" ADD CONSTRAINT "workspace_recovery_escrows_holder_user_id_users_id_fk" FOREIGN KEY ("holder_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workspace_recovery_escrows" ADD CONSTRAINT "workspace_recovery_escrows_invited_by_users_id_fk" FOREIGN KEY ("invited_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workspace_recovery_escrows" ADD CONSTRAINT "workspace_recovery_escrows_key_fk" FOREIGN KEY ("workspace_id","recovery_key_id") REFERENCES "public"."recovery_keys"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "runner_keys" ADD CONSTRAINT "runner_keys_workspace_key_granted_by_users_id_fk" FOREIGN KEY ("workspace_key_granted_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "recovery_keys_live_workspace" ON "recovery_keys" USING btree ("workspace_id") WHERE scope = 'workspace_recovery' and retired_at is null;--> statement-breakpoint
CREATE UNIQUE INDEX "recovery_keys_live_user" ON "recovery_keys" USING btree ("workspace_id","owner_user_id") WHERE scope = 'user_recovery' and retired_at is null;--> statement-breakpoint
ALTER TABLE "recovery_keys" ADD CONSTRAINT "recovery_keys_owner_check" CHECK ((scope = 'user_recovery') = (owner_user_id is not null and encrypted_private_key is not null));--> statement-breakpoint
ALTER TABLE "secret_items" ADD CONSTRAINT "secret_items_protection_check" CHECK (protection in ('platform', 'workspace', 'runner'));--> statement-breakpoint
ALTER TABLE "secret_items" ADD CONSTRAINT "secret_items_workspace_key_check" CHECK ((protection = 'workspace') = (recovery_key_id is not null));