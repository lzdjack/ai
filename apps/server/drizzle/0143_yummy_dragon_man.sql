ALTER TABLE "tickets" ADD COLUMN "plan_first" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "ticket_requests" ADD COLUMN "plan_first" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "ai_tasks" ADD COLUMN "plan_first" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "ai_tasks" ADD COLUMN "plan" jsonb;