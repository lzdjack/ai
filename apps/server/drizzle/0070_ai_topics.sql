ALTER TABLE "ai_inbox" DROP CONSTRAINT "ai_inbox_kind_check";--> statement-breakpoint
ALTER TABLE "ai_sessions" ADD COLUMN "title" text;--> statement-breakpoint
ALTER TABLE "ai_inbox" ADD CONSTRAINT "ai_inbox_kind_check" CHECK (kind in ('message', 'steer', 'stop', 'answer', 'withdraw', 'regenerate', 'select', 'fork'));