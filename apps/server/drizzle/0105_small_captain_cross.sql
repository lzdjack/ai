ALTER TABLE "rounds" ADD COLUMN "repro_env" jsonb;--> statement-breakpoint
ALTER TABLE "tickets" ADD COLUMN "repro_without_env" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "tickets" ADD COLUMN "attachments" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "tickets" ADD CONSTRAINT "tickets_repro_env_check" CHECK (not (repro_without_env and repro_env_code is not null));