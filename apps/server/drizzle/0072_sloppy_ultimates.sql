ALTER TABLE "assistant_actions" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "assistant_messages" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "assistant_sessions" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
DROP TABLE "assistant_actions" CASCADE;--> statement-breakpoint
DROP TABLE "assistant_messages" CASCADE;--> statement-breakpoint
DROP TABLE "assistant_sessions" CASCADE;--> statement-breakpoint
ALTER TABLE "ai_sessions" ADD COLUMN "about_kind" text;--> statement-breakpoint
ALTER TABLE "ai_sessions" ADD COLUMN "about_id" uuid;--> statement-breakpoint
CREATE UNIQUE INDEX "ai_sessions_about_key" ON "ai_sessions" USING btree ("workspace_id","owner_user_id","about_kind","about_id") WHERE kind = 'topic' and about_kind is not null and parent_session_id is null and deleted_at is null;--> statement-breakpoint
ALTER TABLE "ai_sessions" ADD CONSTRAINT "ai_sessions_about_kind_check" CHECK (about_kind in ('skill', 'setup'));--> statement-breakpoint
ALTER TABLE "ai_sessions" ADD CONSTRAINT "ai_sessions_about_check" CHECK ((about_kind is null) = (about_id is null));--> statement-breakpoint
-- 操作来源：以前两种 AI 入口合成一个「ai」；新规则只管以后写的
ALTER TABLE "events" DROP CONSTRAINT "events_client_source_check";--> statement-breakpoint
ALTER TABLE "events" ADD CONSTRAINT "events_client_source_check" CHECK (client_source in ('pc_ui', 'mobile_ui', 'ai', 'api', 'system_sync')) NOT VALID;
