ALTER TABLE "rounds" ADD COLUMN "origin" text DEFAULT 'auto' NOT NULL;--> statement-breakpoint
ALTER TABLE "rounds" ADD COLUMN "taken_over_by" uuid;--> statement-breakpoint
ALTER TABLE "rounds" ADD COLUMN "taken_over_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "rounds" ADD COLUMN "takeover_branch" text;--> statement-breakpoint
ALTER TABLE "rounds" ADD CONSTRAINT "rounds_taken_over_by_users_id_fk" FOREIGN KEY ("taken_over_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rounds" ADD CONSTRAINT "rounds_executor_check" CHECK (executor_type in ('bot', 'human'));--> statement-breakpoint
ALTER TABLE "rounds" ADD CONSTRAINT "rounds_origin_check" CHECK (origin in ('auto', 'human_takeover'));