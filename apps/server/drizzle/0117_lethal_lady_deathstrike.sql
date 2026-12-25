ALTER TABLE "ai_sessions" DROP CONSTRAINT "ai_sessions_about_kind_check";--> statement-breakpoint
DROP INDEX "ai_sessions_triage_key";--> statement-breakpoint
CREATE UNIQUE INDEX "ai_sessions_triage_key" ON "ai_sessions" USING btree ("agent_profile_id","work_item_id",coalesce("owner_user_id", '00000000-0000-0000-0000-000000000000'::uuid)) WHERE kind = 'triage' and deleted_at is null;--> statement-breakpoint
ALTER TABLE "ai_sessions" ADD CONSTRAINT "ai_sessions_about_kind_check" CHECK (about_kind in ('skill', 'setup', 'request'));