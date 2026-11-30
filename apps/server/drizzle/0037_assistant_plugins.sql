ALTER TABLE "assistant_actions" DROP CONSTRAINT "assistant_actions_type_check";--> statement-breakpoint
ALTER TABLE "workspace_modules" ADD COLUMN "assistant_reads" jsonb;--> statement-breakpoint
ALTER TABLE "assistant_actions" ADD CONSTRAINT "assistant_actions_type_check" CHECK (action_type in ('review_reject', 'bot_instruct', 'plugin_call'));