CREATE TABLE "acceptance_checks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"task_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"author_kind" text NOT NULL,
	"steps_ref" text NOT NULL,
	"expected_outcome" text NOT NULL,
	"confirmed_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"rev" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "acceptance_checks_ws_id_key" UNIQUE("workspace_id","id"),
	CONSTRAINT "acceptance_checks_kind_check" CHECK (kind in ('repro', 'acceptance')),
	CONSTRAINT "acceptance_checks_author_kind_check" CHECK (author_kind in ('human', 'blind_session'))
);
--> statement-breakpoint
CREATE TABLE "ai_agent_profiles" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"user_id" uuid,
	"display_name" text NOT NULL,
	"avatar" text,
	"granted_actions" text[] DEFAULT '{}'::text[] NOT NULL,
	"settings" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"rev" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "ai_agent_profiles_ws_id_key" UNIQUE("workspace_id","id"),
	CONSTRAINT "ai_agent_profiles_kind_check" CHECK (kind in ('personal', 'team')),
	CONSTRAINT "ai_agent_profiles_status_check" CHECK (status in ('active', 'disabled')),
	CONSTRAINT "ai_agent_profiles_user_check" CHECK ((kind = 'personal') = (user_id is not null))
);
--> statement-breakpoint
CREATE TABLE "ai_approvals" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"durable_session_id" uuid NOT NULL,
	"call_key" text NOT NULL,
	"session_id" uuid NOT NULL,
	"action_digest" text NOT NULL,
	"system_description" text NOT NULL,
	"ai_rationale" text,
	"risk_level" text NOT NULL,
	"policy_version" text NOT NULL,
	"eligible" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"origin" text NOT NULL,
	"mobile_allowed" boolean DEFAULT false NOT NULL,
	"strong_auth" boolean DEFAULT false NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"decided_by" uuid,
	"decided_via" text,
	"decided_at" timestamp with time zone,
	"expires_at" timestamp with time zone NOT NULL,
	"void_reason" text,
	"rev" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "ai_approvals_ws_id_key" UNIQUE("workspace_id","id"),
	CONSTRAINT "ai_approvals_origin_check" CHECK (origin in ('foreground', 'background')),
	CONSTRAINT "ai_approvals_status_check" CHECK (status in ('pending', 'approved', 'denied', 'expired', 'voided')),
	CONSTRAINT "ai_approvals_decided_via_check" CHECK (decided_via in ('pc', 'mobile', 'auto_review', 'rule'))
);
--> statement-breakpoint
CREATE TABLE "ai_durable_sessions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"owner_user_id" uuid,
	"next_id" bigint DEFAULT 2 NOT NULL,
	"next_seq" bigint DEFAULT 1 NOT NULL,
	"lease_token" bigint DEFAULT 0 NOT NULL,
	"lease_owner" text,
	"lease_expires_at" timestamp with time zone,
	"wake_at" timestamp with time zone,
	"min_worker_version" integer DEFAULT 0 NOT NULL,
	"tainted" boolean DEFAULT false NOT NULL,
	"taint_sources" text[] DEFAULT '{}'::text[] NOT NULL,
	"rev" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "ai_durable_sessions_ws_id_key" UNIQUE("workspace_id","id")
);
--> statement-breakpoint
CREATE TABLE "ai_env_leases" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"env_id" uuid NOT NULL,
	"holder_kind" text NOT NULL,
	"holder_id" uuid NOT NULL,
	"browser_context_id" text,
	"expires_at" timestamp with time zone NOT NULL,
	"rev" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "ai_env_leases_ws_id_key" UNIQUE("workspace_id","id"),
	CONSTRAINT "ai_env_leases_holder_kind_check" CHECK (holder_kind in ('session', 'check', 'human_takeover'))
);
--> statement-breakpoint
CREATE TABLE "ai_environments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"env_key" text NOT NULL,
	"owner_user_id" uuid,
	"kind" text NOT NULL,
	"provider" text NOT NULL,
	"provider_ref" text,
	"isolation_level" text NOT NULL,
	"state" text NOT NULL,
	"image_digest" text,
	"executor_version" text,
	"device_key_fpr" text,
	"snapshot_ref" text,
	"last_active_at" timestamp with time zone,
	"rev" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "ai_environments_ws_id_key" UNIQUE("workspace_id","id"),
	CONSTRAINT "ai_environments_key" UNIQUE("workspace_id","env_key"),
	CONSTRAINT "ai_environments_kind_check" CHECK (kind in ('personal', 'task', 'verify', 'scratch', 'device'))
);
--> statement-breakpoint
CREATE TABLE "ai_inbox" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"session_id" uuid NOT NULL,
	"client_msg_id" text NOT NULL,
	"channel" text DEFAULT 'app' NOT NULL,
	"kind" text NOT NULL,
	"expected_turn_id" bigint,
	"order_no" bigint NOT NULL,
	"payload" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"reject_reason" text,
	"causation_id" uuid,
	"on_behalf_of" uuid,
	"hop_count" integer DEFAULT 0 NOT NULL,
	"rev" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "ai_inbox_ws_id_key" UNIQUE("workspace_id","id"),
	CONSTRAINT "ai_inbox_client_msg_key" UNIQUE("session_id","client_msg_id"),
	CONSTRAINT "ai_inbox_order_key" UNIQUE("session_id","order_no"),
	CONSTRAINT "ai_inbox_channel_check" CHECK (channel in ('app')),
	CONSTRAINT "ai_inbox_kind_check" CHECK (kind in ('message', 'steer', 'stop', 'answer', 'withdraw')),
	CONSTRAINT "ai_inbox_status_check" CHECK (status in ('queued', 'consumed', 'withdrawn', 'rejected', 'converted'))
);
--> statement-breakpoint
CREATE TABLE "ai_outlet_claims" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"durable_session_id" uuid NOT NULL,
	"call_key" text NOT NULL,
	"session_id" uuid NOT NULL,
	"tool_name" text NOT NULL,
	"tool_version" text NOT NULL,
	"effect_class" text NOT NULL,
	"args_digest" text NOT NULL,
	"approval_id" uuid,
	"env_id" uuid,
	"credential_owner_id" uuid,
	"lease_token" bigint NOT NULL,
	"claimed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"status" text DEFAULT 'claimed' NOT NULL,
	"result_ref" text,
	"rev" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "ai_outlet_claims_ws_id_key" UNIQUE("workspace_id","id"),
	CONSTRAINT "ai_outlet_claims_call_key" UNIQUE("durable_session_id","call_key"),
	CONSTRAINT "ai_outlet_claims_effect_class_check" CHECK (effect_class in ('read', 'idempotent', 'irreversible', 'formal_request')),
	CONSTRAINT "ai_outlet_claims_status_check" CHECK (status in ('claimed', 'succeeded', 'failed', 'in_doubt'))
);
--> statement-breakpoint
CREATE TABLE "ai_record_conversations" (
	"workspace_id" uuid NOT NULL,
	"durable_session_id" uuid NOT NULL,
	"id" bigint NOT NULL,
	"owner_conversation_id" bigint,
	"owner_task_id" bigint,
	"record" json NOT NULL,
	CONSTRAINT "ai_record_conversations_pkey" PRIMARY KEY("durable_session_id","id")
);
--> statement-breakpoint
CREATE TABLE "ai_record_document_revisions" (
	"workspace_id" uuid NOT NULL,
	"durable_session_id" uuid NOT NULL,
	"document_id" bigint NOT NULL,
	"seq" bigint NOT NULL,
	"kind" text NOT NULL,
	"version" integer NOT NULL,
	"content" json NOT NULL,
	CONSTRAINT "ai_record_document_revisions_pkey" PRIMARY KEY("durable_session_id","document_id","seq")
);
--> statement-breakpoint
CREATE TABLE "ai_record_documents" (
	"workspace_id" uuid NOT NULL,
	"durable_session_id" uuid NOT NULL,
	"id" bigint NOT NULL,
	"address" text NOT NULL,
	"scope" text NOT NULL,
	"kind" text NOT NULL,
	"created_seq" bigint NOT NULL,
	"retired_seq" bigint,
	"record" json NOT NULL,
	CONSTRAINT "ai_record_documents_pkey" PRIMARY KEY("durable_session_id","id")
);
--> statement-breakpoint
CREATE TABLE "ai_record_entries" (
	"workspace_id" uuid NOT NULL,
	"durable_session_id" uuid NOT NULL,
	"id" bigint NOT NULL,
	"conversation_id" bigint NOT NULL,
	"head" bigint,
	"commit_seq" bigint NOT NULL,
	"record" json NOT NULL,
	CONSTRAINT "ai_record_entries_pkey" PRIMARY KEY("durable_session_id","id")
);
--> statement-breakpoint
CREATE TABLE "ai_record_ids" (
	"workspace_id" uuid NOT NULL,
	"durable_session_id" uuid NOT NULL,
	"id" bigint NOT NULL,
	"record_type" text NOT NULL,
	CONSTRAINT "ai_record_ids_pkey" PRIMARY KEY("durable_session_id","id")
);
--> statement-breakpoint
CREATE TABLE "ai_record_submissions" (
	"workspace_id" uuid NOT NULL,
	"durable_session_id" uuid NOT NULL,
	"id" bigint NOT NULL,
	"conversation_id" bigint NOT NULL,
	"request_id" text,
	"status" text NOT NULL,
	"record" json NOT NULL,
	CONSTRAINT "ai_record_submissions_pkey" PRIMARY KEY("durable_session_id","id")
);
--> statement-breakpoint
CREATE TABLE "ai_record_tasks" (
	"workspace_id" uuid NOT NULL,
	"durable_session_id" uuid NOT NULL,
	"id" bigint NOT NULL,
	"conversation_id" bigint NOT NULL,
	"kind" text NOT NULL,
	"status" text NOT NULL,
	"abort_requested" boolean NOT NULL,
	"background" boolean NOT NULL,
	"record" json NOT NULL,
	CONSTRAINT "ai_record_tasks_pkey" PRIMARY KEY("durable_session_id","id")
);
--> statement-breakpoint
CREATE TABLE "ai_session_views" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"session_id" uuid NOT NULL,
	"through_seq" bigint DEFAULT 0 NOT NULL,
	"view" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"rev" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "ai_session_views_ws_id_key" UNIQUE("workspace_id","id"),
	CONSTRAINT "ai_session_views_session_key" UNIQUE("session_id")
);
--> statement-breakpoint
CREATE TABLE "ai_sessions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"durable_session_id" uuid NOT NULL,
	"conversation_id" bigint DEFAULT 1 NOT NULL,
	"owner_user_id" uuid,
	"agent_profile_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"parent_session_id" uuid,
	"forked_from_entry" bigint,
	"work_item_id" uuid,
	"task_id" uuid,
	"status" text DEFAULT 'active' NOT NULL,
	"rev" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "ai_sessions_ws_id_key" UNIQUE("workspace_id","id"),
	CONSTRAINT "ai_sessions_conversation_key" UNIQUE("durable_session_id","conversation_id"),
	CONSTRAINT "ai_sessions_kind_check" CHECK (kind in ('main', 'topic', 'task', 'routine_run', 'scratch', 'triage')),
	CONSTRAINT "ai_sessions_status_check" CHECK (status in ('active', 'archived'))
);
--> statement-breakpoint
CREATE TABLE "ai_tasks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"work_item_kind" text NOT NULL,
	"work_item_id" uuid,
	"parent_task_id" uuid,
	"workflow_instance_id" uuid,
	"node_run_id" uuid,
	"kind" text NOT NULL,
	"round_no" integer DEFAULT 1 NOT NULL,
	"owner_user_id" uuid NOT NULL,
	"session_id" uuid,
	"env_id" uuid,
	"repos" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"base_sha" text,
	"head_sha" text,
	"branch" text,
	"status" text DEFAULT 'active' NOT NULL,
	"iteration_count" integer DEFAULT 0 NOT NULL,
	"last_activity_at" timestamp with time zone,
	"rev" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "ai_tasks_ws_id_key" UNIQUE("workspace_id","id"),
	CONSTRAINT "ai_tasks_work_item_kind_check" CHECK (work_item_kind in ('requirement', 'bug', 'none')),
	CONSTRAINT "ai_tasks_kind_check" CHECK (kind in ('code', 'research')),
	CONSTRAINT "ai_tasks_status_check" CHECK (status in ('active', 'done', 'failed', 'cancelled'))
);
--> statement-breakpoint
CREATE TABLE "audit_log" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"seq" bigint NOT NULL,
	"actor" text NOT NULL,
	"on_behalf_of" uuid,
	"action" text NOT NULL,
	"target" text NOT NULL,
	"digest" text NOT NULL,
	"device" text,
	"prev_hash" text,
	"hash" text NOT NULL,
	"rev" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "audit_log_ws_id_key" UNIQUE("workspace_id","id"),
	CONSTRAINT "audit_log_seq_key" UNIQUE("workspace_id","seq")
);
--> statement-breakpoint
CREATE TABLE "commitments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"session_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"target" jsonb NOT NULL,
	"due_at" timestamp with time zone,
	"rev" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "commitments_ws_id_key" UNIQUE("workspace_id","id"),
	CONSTRAINT "commitments_kind_check" CHECK (kind in ('watch', 'timer'))
);
--> statement-breakpoint
CREATE TABLE "constraints" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"owner_user_id" uuid NOT NULL,
	"scope" text NOT NULL,
	"session_id" uuid,
	"text" text NOT NULL,
	"source_session_id" uuid NOT NULL,
	"source_entry_id" bigint NOT NULL,
	"confirmed_by" uuid,
	"expires_at" timestamp with time zone,
	"rev" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "constraints_ws_id_key" UNIQUE("workspace_id","id"),
	CONSTRAINT "constraints_scope_check" CHECK (scope in ('session', 'user')),
	CONSTRAINT "constraints_session_check" CHECK ((scope = 'session') = (session_id is not null))
);
--> statement-breakpoint
CREATE TABLE "evidence_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"task_id" uuid NOT NULL,
	"check_id" uuid,
	"commit_sha" text NOT NULL,
	"env_image_digest" text,
	"command" text NOT NULL,
	"exit_code" integer,
	"log_ref" text,
	"sha256" text,
	"producer" text NOT NULL,
	"rev" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "evidence_items_ws_id_key" UNIQUE("workspace_id","id")
);
--> statement-breakpoint
CREATE TABLE "gate_verdicts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"task_id" uuid NOT NULL,
	"commit_sha" text NOT NULL,
	"policy_version" text NOT NULL,
	"result" text NOT NULL,
	"level" text NOT NULL,
	"evidence_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"reasons" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"rev" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "gate_verdicts_ws_id_key" UNIQUE("workspace_id","id"),
	CONSTRAINT "gate_verdicts_key" UNIQUE("task_id","commit_sha","policy_version"),
	CONSTRAINT "gate_verdicts_result_check" CHECK (result in ('pass', 'fail', 'needs_human')),
	CONSTRAINT "gate_verdicts_level_check" CHECK (level in ('L0', 'L1', 'L2'))
);
--> statement-breakpoint
CREATE TABLE "memory_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"scope" text NOT NULL,
	"owner_user_id" uuid,
	"text" text NOT NULL,
	"source_session_id" uuid,
	"source_entry_id" bigint,
	"source_trust" text NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"rev" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "memory_items_ws_id_key" UNIQUE("workspace_id","id"),
	CONSTRAINT "memory_items_scope_check" CHECK (scope in ('user', 'space')),
	CONSTRAINT "memory_items_source_trust_check" CHECK (source_trust in ('trusted', 'untrusted')),
	CONSTRAINT "memory_items_status_check" CHECK (status in ('active', 'pending_confirm', 'deleted')),
	CONSTRAINT "memory_items_owner_check" CHECK ((scope = 'user') = (owner_user_id is not null))
);
--> statement-breakpoint
CREATE TABLE "schedule_fires" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"schedule_id" uuid NOT NULL,
	"planned_at" timestamp with time zone NOT NULL,
	"inbox_id" uuid,
	"rev" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "schedule_fires_ws_id_key" UNIQUE("workspace_id","id"),
	CONSTRAINT "schedule_fires_key" UNIQUE("schedule_id","planned_at")
);
--> statement-breakpoint
CREATE TABLE "schedules" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"owner_user_id" uuid,
	"agent_profile_id" uuid NOT NULL,
	"rule" jsonb NOT NULL,
	"tool_scope" jsonb NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"rev" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "schedules_ws_id_key" UNIQUE("workspace_id","id"),
	CONSTRAINT "schedules_status_check" CHECK (status in ('active', 'paused'))
);
--> statement-breakpoint
CREATE TABLE "scratch_exports" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"session_id" uuid NOT NULL,
	"content_sha256" text NOT NULL,
	"exported_by" uuid NOT NULL,
	"rev" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "scratch_exports_ws_id_key" UNIQUE("workspace_id","id")
);
--> statement-breakpoint
CREATE TABLE "tenant_shards" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"db_dsn_ref" text NOT NULL,
	"rev" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "tenant_shards_ws_id_key" UNIQUE("workspace_id","id"),
	CONSTRAINT "tenant_shards_workspace_key" UNIQUE("workspace_id")
);
--> statement-breakpoint
CREATE TABLE "user_changes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"user_seq" bigint,
	"kind" text NOT NULL,
	"ref_id" uuid,
	"rev" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "user_changes_ws_id_key" UNIQUE("workspace_id","id"),
	CONSTRAINT "user_changes_seq_key" UNIQUE("workspace_id","user_id","user_seq"),
	CONSTRAINT "user_changes_kind_check" CHECK (kind in ('session_created', 'session_deleted', 'inbox_item', 'card_count', 'task_updated'))
);
--> statement-breakpoint
ALTER TABLE "outbox" ADD COLUMN "dedupe_key" text;--> statement-breakpoint
ALTER TABLE "acceptance_checks" ADD CONSTRAINT "acceptance_checks_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "acceptance_checks" ADD CONSTRAINT "acceptance_checks_confirmed_by_users_id_fk" FOREIGN KEY ("confirmed_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "acceptance_checks" ADD CONSTRAINT "acceptance_checks_task_fk" FOREIGN KEY ("workspace_id","task_id") REFERENCES "public"."ai_tasks"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_agent_profiles" ADD CONSTRAINT "ai_agent_profiles_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_agent_profiles" ADD CONSTRAINT "ai_agent_profiles_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_approvals" ADD CONSTRAINT "ai_approvals_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_approvals" ADD CONSTRAINT "ai_approvals_decided_by_users_id_fk" FOREIGN KEY ("decided_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_approvals" ADD CONSTRAINT "ai_approvals_durable_fk" FOREIGN KEY ("workspace_id","durable_session_id") REFERENCES "public"."ai_durable_sessions"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_approvals" ADD CONSTRAINT "ai_approvals_session_fk" FOREIGN KEY ("workspace_id","session_id") REFERENCES "public"."ai_sessions"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_durable_sessions" ADD CONSTRAINT "ai_durable_sessions_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_durable_sessions" ADD CONSTRAINT "ai_durable_sessions_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_env_leases" ADD CONSTRAINT "ai_env_leases_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_env_leases" ADD CONSTRAINT "ai_env_leases_env_fk" FOREIGN KEY ("workspace_id","env_id") REFERENCES "public"."ai_environments"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_environments" ADD CONSTRAINT "ai_environments_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_environments" ADD CONSTRAINT "ai_environments_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_inbox" ADD CONSTRAINT "ai_inbox_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_inbox" ADD CONSTRAINT "ai_inbox_session_fk" FOREIGN KEY ("workspace_id","session_id") REFERENCES "public"."ai_sessions"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_outlet_claims" ADD CONSTRAINT "ai_outlet_claims_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_outlet_claims" ADD CONSTRAINT "ai_outlet_claims_credential_owner_id_users_id_fk" FOREIGN KEY ("credential_owner_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_outlet_claims" ADD CONSTRAINT "ai_outlet_claims_durable_fk" FOREIGN KEY ("workspace_id","durable_session_id") REFERENCES "public"."ai_durable_sessions"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_outlet_claims" ADD CONSTRAINT "ai_outlet_claims_session_fk" FOREIGN KEY ("workspace_id","session_id") REFERENCES "public"."ai_sessions"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_outlet_claims" ADD CONSTRAINT "ai_outlet_claims_approval_fk" FOREIGN KEY ("workspace_id","approval_id") REFERENCES "public"."ai_approvals"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_outlet_claims" ADD CONSTRAINT "ai_outlet_claims_env_fk" FOREIGN KEY ("workspace_id","env_id") REFERENCES "public"."ai_environments"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_record_conversations" ADD CONSTRAINT "ai_record_conversations_session_fk" FOREIGN KEY ("workspace_id","durable_session_id") REFERENCES "public"."ai_durable_sessions"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_record_document_revisions" ADD CONSTRAINT "ai_record_document_revisions_session_fk" FOREIGN KEY ("workspace_id","durable_session_id") REFERENCES "public"."ai_durable_sessions"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_record_documents" ADD CONSTRAINT "ai_record_documents_session_fk" FOREIGN KEY ("workspace_id","durable_session_id") REFERENCES "public"."ai_durable_sessions"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_record_entries" ADD CONSTRAINT "ai_record_entries_session_fk" FOREIGN KEY ("workspace_id","durable_session_id") REFERENCES "public"."ai_durable_sessions"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_record_ids" ADD CONSTRAINT "ai_record_ids_session_fk" FOREIGN KEY ("workspace_id","durable_session_id") REFERENCES "public"."ai_durable_sessions"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_record_submissions" ADD CONSTRAINT "ai_record_submissions_session_fk" FOREIGN KEY ("workspace_id","durable_session_id") REFERENCES "public"."ai_durable_sessions"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_record_tasks" ADD CONSTRAINT "ai_record_tasks_session_fk" FOREIGN KEY ("workspace_id","durable_session_id") REFERENCES "public"."ai_durable_sessions"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_session_views" ADD CONSTRAINT "ai_session_views_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_session_views" ADD CONSTRAINT "ai_session_views_session_fk" FOREIGN KEY ("workspace_id","session_id") REFERENCES "public"."ai_sessions"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_sessions" ADD CONSTRAINT "ai_sessions_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_sessions" ADD CONSTRAINT "ai_sessions_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_sessions" ADD CONSTRAINT "ai_sessions_durable_fk" FOREIGN KEY ("workspace_id","durable_session_id") REFERENCES "public"."ai_durable_sessions"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_sessions" ADD CONSTRAINT "ai_sessions_agent_fk" FOREIGN KEY ("workspace_id","agent_profile_id") REFERENCES "public"."ai_agent_profiles"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_sessions" ADD CONSTRAINT "ai_sessions_parent_fk" FOREIGN KEY ("workspace_id","parent_session_id") REFERENCES "public"."ai_sessions"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_sessions" ADD CONSTRAINT "ai_sessions_task_fk" FOREIGN KEY ("workspace_id","task_id") REFERENCES "public"."ai_tasks"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_tasks" ADD CONSTRAINT "ai_tasks_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_tasks" ADD CONSTRAINT "ai_tasks_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_tasks" ADD CONSTRAINT "ai_tasks_parent_fk" FOREIGN KEY ("workspace_id","parent_task_id") REFERENCES "public"."ai_tasks"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_tasks" ADD CONSTRAINT "ai_tasks_session_fk" FOREIGN KEY ("workspace_id","session_id") REFERENCES "public"."ai_sessions"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_tasks" ADD CONSTRAINT "ai_tasks_env_fk" FOREIGN KEY ("workspace_id","env_id") REFERENCES "public"."ai_environments"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audit_log" ADD CONSTRAINT "audit_log_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commitments" ADD CONSTRAINT "commitments_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commitments" ADD CONSTRAINT "commitments_session_fk" FOREIGN KEY ("workspace_id","session_id") REFERENCES "public"."ai_sessions"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "constraints" ADD CONSTRAINT "constraints_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "constraints" ADD CONSTRAINT "constraints_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "constraints" ADD CONSTRAINT "constraints_confirmed_by_users_id_fk" FOREIGN KEY ("confirmed_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "constraints" ADD CONSTRAINT "constraints_session_fk" FOREIGN KEY ("workspace_id","session_id") REFERENCES "public"."ai_sessions"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "constraints" ADD CONSTRAINT "constraints_source_fk" FOREIGN KEY ("workspace_id","source_session_id") REFERENCES "public"."ai_sessions"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "evidence_items" ADD CONSTRAINT "evidence_items_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "evidence_items" ADD CONSTRAINT "evidence_items_task_fk" FOREIGN KEY ("workspace_id","task_id") REFERENCES "public"."ai_tasks"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "evidence_items" ADD CONSTRAINT "evidence_items_check_fk" FOREIGN KEY ("workspace_id","check_id") REFERENCES "public"."acceptance_checks"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gate_verdicts" ADD CONSTRAINT "gate_verdicts_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gate_verdicts" ADD CONSTRAINT "gate_verdicts_task_fk" FOREIGN KEY ("workspace_id","task_id") REFERENCES "public"."ai_tasks"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "memory_items" ADD CONSTRAINT "memory_items_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "memory_items" ADD CONSTRAINT "memory_items_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "memory_items" ADD CONSTRAINT "memory_items_source_fk" FOREIGN KEY ("workspace_id","source_session_id") REFERENCES "public"."ai_sessions"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "schedule_fires" ADD CONSTRAINT "schedule_fires_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "schedule_fires" ADD CONSTRAINT "schedule_fires_schedule_fk" FOREIGN KEY ("workspace_id","schedule_id") REFERENCES "public"."schedules"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "schedule_fires" ADD CONSTRAINT "schedule_fires_inbox_fk" FOREIGN KEY ("workspace_id","inbox_id") REFERENCES "public"."ai_inbox"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "schedules" ADD CONSTRAINT "schedules_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "schedules" ADD CONSTRAINT "schedules_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "schedules" ADD CONSTRAINT "schedules_agent_fk" FOREIGN KEY ("workspace_id","agent_profile_id") REFERENCES "public"."ai_agent_profiles"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scratch_exports" ADD CONSTRAINT "scratch_exports_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scratch_exports" ADD CONSTRAINT "scratch_exports_exported_by_users_id_fk" FOREIGN KEY ("exported_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scratch_exports" ADD CONSTRAINT "scratch_exports_session_fk" FOREIGN KEY ("workspace_id","session_id") REFERENCES "public"."ai_sessions"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tenant_shards" ADD CONSTRAINT "tenant_shards_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_changes" ADD CONSTRAINT "user_changes_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_changes" ADD CONSTRAINT "user_changes_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "ai_agent_profiles_personal_key" ON "ai_agent_profiles" USING btree ("workspace_id","user_id") WHERE kind = 'personal';--> statement-breakpoint
CREATE UNIQUE INDEX "ai_agent_profiles_team_key" ON "ai_agent_profiles" USING btree ("workspace_id") WHERE kind = 'team';--> statement-breakpoint
CREATE UNIQUE INDEX "ai_approvals_pending_key" ON "ai_approvals" USING btree ("durable_session_id","call_key") WHERE status = 'pending';--> statement-breakpoint
CREATE INDEX "ai_durable_sessions_wake_idx" ON "ai_durable_sessions" USING btree ("wake_at") WHERE wake_at is not null and deleted_at is null;--> statement-breakpoint
CREATE INDEX "ai_env_leases_env_idx" ON "ai_env_leases" USING btree ("env_id","expires_at");--> statement-breakpoint
CREATE INDEX "ai_inbox_queued_idx" ON "ai_inbox" USING btree ("session_id","order_no") WHERE status = 'queued';--> statement-breakpoint
CREATE INDEX "ai_record_documents_address_idx" ON "ai_record_documents" USING btree ("durable_session_id","address","created_seq");--> statement-breakpoint
CREATE INDEX "ai_record_documents_scope_idx" ON "ai_record_documents" USING btree ("durable_session_id","scope","id");--> statement-breakpoint
CREATE INDEX "ai_record_entries_conversation_idx" ON "ai_record_entries" USING btree ("durable_session_id","conversation_id","id");--> statement-breakpoint
CREATE INDEX "ai_record_entries_head_idx" ON "ai_record_entries" USING btree ("durable_session_id","conversation_id","id") WHERE head is not null;--> statement-breakpoint
CREATE INDEX "ai_record_entries_seq_idx" ON "ai_record_entries" USING btree ("durable_session_id","commit_seq");--> statement-breakpoint
CREATE INDEX "ai_record_submissions_request_idx" ON "ai_record_submissions" USING btree ("durable_session_id","conversation_id","request_id");--> statement-breakpoint
CREATE INDEX "ai_record_submissions_status_idx" ON "ai_record_submissions" USING btree ("durable_session_id","status","id");--> statement-breakpoint
CREATE INDEX "ai_record_tasks_status_idx" ON "ai_record_tasks" USING btree ("durable_session_id","status","id");--> statement-breakpoint
CREATE INDEX "ai_record_tasks_conversation_idx" ON "ai_record_tasks" USING btree ("durable_session_id","conversation_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "ai_sessions_main_key" ON "ai_sessions" USING btree ("workspace_id","owner_user_id") WHERE kind = 'main' and deleted_at is null;--> statement-breakpoint
CREATE UNIQUE INDEX "ai_sessions_triage_key" ON "ai_sessions" USING btree ("agent_profile_id","work_item_id") WHERE kind = 'triage' and deleted_at is null;--> statement-breakpoint
CREATE INDEX "ai_sessions_owner_idx" ON "ai_sessions" USING btree ("workspace_id","owner_user_id","kind");--> statement-breakpoint
CREATE UNIQUE INDEX "ai_tasks_single_writer_key" ON "ai_tasks" USING btree ("work_item_id") WHERE kind = 'code' and parent_task_id is null and status = 'active' and work_item_id is not null;--> statement-breakpoint
CREATE INDEX "user_changes_pending_idx" ON "user_changes" USING btree ("created_at") WHERE user_seq is null;--> statement-breakpoint
CREATE UNIQUE INDEX "outbox_dedupe_key" ON "outbox" USING btree ("workspace_id","dedupe_key") WHERE dedupe_key is not null;