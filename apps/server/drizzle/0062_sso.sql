CREATE TABLE "workspace_sso_providers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"name" text NOT NULL,
	"protocol" text NOT NULL,
	"domain_id" uuid NOT NULL,
	"slug" text NOT NULL,
	"enabled" boolean DEFAULT false NOT NULL,
	"enforced" boolean DEFAULT false NOT NULL,
	"auto_join" boolean DEFAULT true NOT NULL,
	"join_role_id" uuid,
	"join_org_unit_id" uuid,
	"oidc_issuer" text,
	"oidc_client_id" text,
	"oidc_secret_ciphertext" text,
	"oidc_secret_wrapped_dek" text,
	"saml_metadata_url" text,
	"saml_metadata_xml" text,
	"tested_hash" text,
	"tested_at" timestamp with time zone,
	"tested_email" text,
	"last_login_at" timestamp with time zone,
	"rev" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "workspace_sso_providers_ws_id_key" UNIQUE("workspace_id","id"),
	CONSTRAINT "workspace_sso_providers_protocol_check" CHECK (protocol in ('oidc', 'saml'))
);
--> statement-breakpoint
CREATE TABLE "sso_login_attempts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"provider_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"client" text,
	"state_hash" text NOT NULL,
	"nonce" text,
	"code_verifier" text,
	"saml_request_id" text,
	"client_challenge" text,
	"draft_ciphertext" text,
	"draft_wrapped_dek" text,
	"draft_hash" text,
	"tester_id" uuid,
	"status" text DEFAULT 'pending' NOT NULL,
	"user_id" uuid,
	"email" text,
	"error" text,
	"code_hash" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"finished_at" timestamp with time zone,
	"used_at" timestamp with time zone,
	CONSTRAINT "sso_login_attempts_kind_check" CHECK (kind in ('login', 'test')),
	CONSTRAINT "sso_login_attempts_client_check" CHECK (client in ('desktop', 'mobile', 'web')),
	CONSTRAINT "sso_login_attempts_status_check" CHECK (status in ('pending', 'passed', 'failed'))
);
--> statement-breakpoint
ALTER TABLE "workspace_sso_providers" ADD CONSTRAINT "workspace_sso_providers_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workspace_sso_providers" ADD CONSTRAINT "workspace_sso_providers_domain_fk" FOREIGN KEY ("workspace_id","domain_id") REFERENCES "public"."workspace_domains"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workspace_sso_providers" ADD CONSTRAINT "workspace_sso_providers_join_role_fk" FOREIGN KEY ("workspace_id","join_role_id") REFERENCES "public"."roles"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workspace_sso_providers" ADD CONSTRAINT "workspace_sso_providers_join_org_unit_fk" FOREIGN KEY ("workspace_id","join_org_unit_id") REFERENCES "public"."org_units"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sso_login_attempts" ADD CONSTRAINT "sso_login_attempts_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sso_login_attempts" ADD CONSTRAINT "sso_login_attempts_tester_id_users_id_fk" FOREIGN KEY ("tester_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sso_login_attempts" ADD CONSTRAINT "sso_login_attempts_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "workspace_sso_providers_slug_key" ON "workspace_sso_providers" USING btree ("slug");--> statement-breakpoint
CREATE UNIQUE INDEX "workspace_sso_providers_domain_key" ON "workspace_sso_providers" USING btree ("workspace_id","domain_id") WHERE deleted_at is null;--> statement-breakpoint
CREATE UNIQUE INDEX "sso_login_attempts_state_key" ON "sso_login_attempts" USING btree ("state_hash");--> statement-breakpoint
CREATE UNIQUE INDEX "sso_login_attempts_code_key" ON "sso_login_attempts" USING btree ("code_hash");--> statement-breakpoint
CREATE UNIQUE INDEX "user_auth_methods_subject_key" ON "user_auth_methods" USING btree ("provider","tenant_key","subject");--> statement-breakpoint
CREATE INDEX "user_auth_methods_user_idx" ON "user_auth_methods" USING btree ("user_id");