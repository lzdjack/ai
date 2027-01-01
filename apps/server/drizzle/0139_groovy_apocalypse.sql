-- 手加的几行（docs/10 §17.11）：团队自己加的种类没有了，用着它们的改成「其他」；每种事项单独的那份页面没有了
-- 表按空间隔离，做迁移的账号平时也看不到行；先放开，security.sql 在每次迁移完会重新锁上
ALTER TABLE "tickets" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "ai_tasks" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "ui_layouts" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "ui_layout_versions" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "ui_layout_drafts" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
UPDATE "tickets" SET "kind" = 'other' WHERE "kind" NOT IN ('bug', 'requirement', 'other');--> statement-breakpoint
UPDATE "ai_tasks" SET "work_item_kind" = 'other' WHERE "work_item_kind" NOT IN ('bug', 'requirement', 'other', 'none');--> statement-breakpoint
DELETE FROM "ui_layout_drafts" WHERE "slot" LIKE 'item_page:%';--> statement-breakpoint
-- 这张表只许加不许改；这个触发器在 security.sql 里，每次迁移完都会重新建
DROP TRIGGER IF EXISTS cc_append_only ON "ui_layout_versions";--> statement-breakpoint
DELETE FROM "ui_layout_versions" v USING "ui_layouts" l WHERE l."id" = v."layout_id" AND l."slot" LIKE 'item_page:%';--> statement-breakpoint
DELETE FROM "ui_layouts" WHERE "slot" LIKE 'item_page:%';--> statement-breakpoint
ALTER TABLE "item_kind_versions" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "item_kinds" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "audit_log" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "scratch_exports" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "tenant_shards" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
DROP TABLE "item_kind_versions" CASCADE;--> statement-breakpoint
DROP TABLE "item_kinds" CASCADE;--> statement-breakpoint
DROP TABLE "audit_log" CASCADE;--> statement-breakpoint
DROP TABLE "scratch_exports" CASCADE;--> statement-breakpoint
DROP TABLE "tenant_shards" CASCADE;--> statement-breakpoint
ALTER TABLE "node_runs" DROP CONSTRAINT "node_runs_run_mode_check";--> statement-breakpoint
ALTER TABLE "rounds" DROP CONSTRAINT "rounds_cause_check";--> statement-breakpoint
ALTER TABLE "ui_layouts" DROP CONSTRAINT "ui_layouts_slot_check";--> statement-breakpoint
ALTER TABLE "triggers" DROP CONSTRAINT "triggers_webhook_secret_fk";
--> statement-breakpoint
DROP INDEX "tickets_item_fields_idx";--> statement-breakpoint
DROP INDEX "tickets_kind_idx";--> statement-breakpoint
DROP INDEX "tickets_parent_idx";--> statement-breakpoint
DROP INDEX "release_tasks_bundle_idx";--> statement-breakpoint
ALTER TABLE "tickets" drop column "no";--> statement-breakpoint
ALTER TABLE "tickets" ADD COLUMN "no" text GENERATED ALWAYS AS ('M-' || seq_no::text) STORED;--> statement-breakpoint
-- 删掉那一列时它的索引也没了，照原样建回来
CREATE INDEX "tickets_no_idx" ON "tickets" USING btree ("workspace_id","no");--> statement-breakpoint
ALTER TABLE "node_runs" DROP COLUMN "run_mode";--> statement-breakpoint
ALTER TABLE "node_runs" DROP COLUMN "candidate_group_id";--> statement-breakpoint
ALTER TABLE "runners" DROP COLUMN "network_zone";--> statement-breakpoint
ALTER TABLE "runners" DROP COLUMN "network_profile_id";--> statement-breakpoint
ALTER TABLE "org_units" DROP COLUMN "external_dept_id";--> statement-breakpoint
ALTER TABLE "connectors" DROP COLUMN "health_state";--> statement-breakpoint
ALTER TABLE "evidences" DROP COLUMN "visibility_scope";--> statement-breakpoint
ALTER TABLE "reviews" DROP COLUMN "self_delivery";--> statement-breakpoint
ALTER TABLE "rounds" DROP COLUMN "stale_reason";--> statement-breakpoint
ALTER TABLE "rounds" DROP COLUMN "contract_snapshot";--> statement-breakpoint
ALTER TABLE "tickets" DROP COLUMN "item_fields";--> statement-breakpoint
ALTER TABLE "tickets" DROP COLUMN "no_prefix";--> statement-breakpoint
ALTER TABLE "tickets" DROP COLUMN "parent_ref_type";--> statement-breakpoint
ALTER TABLE "tickets" DROP COLUMN "parent_ref_id";--> statement-breakpoint
ALTER TABLE "release_tasks" DROP COLUMN "bundle_id";--> statement-breakpoint
ALTER TABLE "triggers" DROP COLUMN "webhook_secret_id";--> statement-breakpoint
ALTER TABLE "ai_agent_profiles" DROP COLUMN "granted_actions";--> statement-breakpoint
ALTER TABLE "ai_env_leases" DROP COLUMN "browser_context_id";--> statement-breakpoint
ALTER TABLE "ai_environments" DROP COLUMN "image_digest";--> statement-breakpoint
ALTER TABLE "ai_environments" DROP COLUMN "snapshot_ref";--> statement-breakpoint
ALTER TABLE "ai_inbox" DROP COLUMN "causation_id";--> statement-breakpoint
ALTER TABLE "ai_inbox" DROP COLUMN "hop_count";--> statement-breakpoint
ALTER TABLE "ai_tasks" DROP COLUMN "iteration_count";--> statement-breakpoint
ALTER TABLE "evidence_items" DROP COLUMN "env_image_digest";--> statement-breakpoint
ALTER TABLE "rounds" ADD CONSTRAINT "rounds_cause_check" CHECK (cause in ('new', 'code_rejected', 'test_rejected', 'mr_rejected', 'main_conflict', 'manual_restart'));--> statement-breakpoint
ALTER TABLE "tickets" ADD CONSTRAINT "tickets_kind_check" CHECK (kind in ('bug', 'requirement', 'other'));--> statement-breakpoint
ALTER TABLE "ai_tasks" ADD CONSTRAINT "ai_tasks_work_item_kind_check" CHECK (work_item_kind in ('bug', 'requirement', 'other', 'none'));--> statement-breakpoint
ALTER TABLE "ui_layouts" ADD CONSTRAINT "ui_layouts_slot_check" CHECK (slot in ('board','ticket_side','ai_side','item_page') or slot ~ '^ext:[a-z][a-z0-9-]{1,62}:[a-z][a-z0-9_-]{0,62}$');