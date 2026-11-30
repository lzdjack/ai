ALTER TABLE "assistant_actions" DROP CONSTRAINT "assistant_actions_type_check";--> statement-breakpoint
ALTER TABLE "rounds" ADD COLUMN "supplements" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "bot_questions" ADD COLUMN "evidence_refs" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "assistant_actions" ADD CONSTRAINT "assistant_actions_type_check" CHECK (action_type in ('review_reject', 'bot_instruct'));