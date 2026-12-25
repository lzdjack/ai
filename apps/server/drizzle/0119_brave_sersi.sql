ALTER TABLE "users" ADD COLUMN "ai_instructions" text;--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_ai_instructions_check" CHECK (char_length(ai_instructions) between 1 and 1500);