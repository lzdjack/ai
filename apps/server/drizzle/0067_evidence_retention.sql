ALTER TABLE "projects" ADD COLUMN "evidence_purge" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "evidence_keep_days" integer DEFAULT 90 NOT NULL;--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "evidence_keep_from" text DEFAULT 'ticket_end' NOT NULL;--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "evidence_purge_hour" integer DEFAULT 3 NOT NULL;--> statement-breakpoint
ALTER TABLE "tickets" ADD COLUMN "closed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "projects" ADD CONSTRAINT "projects_evidence_keep_from_check" CHECK (evidence_keep_from in ('ticket_end', 'captured'));--> statement-breakpoint
ALTER TABLE "projects" ADD CONSTRAINT "projects_evidence_keep_days_check" CHECK (evidence_keep_days between 1 and 3650);--> statement-breakpoint
ALTER TABLE "projects" ADD CONSTRAINT "projects_evidence_purge_hour_check" CHECK (evidence_purge_hour between 0 and 23);