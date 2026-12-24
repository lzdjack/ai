ALTER TABLE "projects" DROP CONSTRAINT "projects_no_owner_policy_check";--> statement-breakpoint
ALTER TABLE "ticket_assignees" DROP CONSTRAINT "ticket_assignees_source_check";--> statement-breakpoint
ALTER TABLE "ai_blocked_actions" DROP CONSTRAINT "ai_blocked_actions_kind_check";--> statement-breakpoint
ALTER TABLE "projects" ALTER COLUMN "no_owner_policy" SET DEFAULT 'auto';--> statement-breakpoint
ALTER TABLE "projects" ADD CONSTRAINT "projects_no_owner_policy_check" CHECK (no_owner_policy in ('auto', 'wait', 'fallback'));--> statement-breakpoint
ALTER TABLE "ticket_assignees" ADD CONSTRAINT "ticket_assignees_source_check" CHECK (source in ('auto', 'manual', 'temp_override', 'triage', 'likely'));--> statement-breakpoint
ALTER TABLE "ai_blocked_actions" ADD CONSTRAINT "ai_blocked_actions_kind_check" CHECK (kind in ('capability', 'rule', 'auto_review', 'hard', 'later'));