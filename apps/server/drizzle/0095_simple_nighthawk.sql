ALTER TABLE "ai_environments" DROP CONSTRAINT "ai_environments_provider_check";--> statement-breakpoint
ALTER TABLE "runners" ADD COLUMN "computer_slots" jsonb;--> statement-breakpoint
ALTER TABLE "ai_environments" ADD CONSTRAINT "ai_environments_provider_check" CHECK (provider in ('local-host', 'runner', 'docker', 'k8s'));