ALTER TABLE "repo_targets" ALTER COLUMN "probe_notes" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "repo_targets" ALTER COLUMN "probe_notes" SET DATA TYPE jsonb USING '[]'::jsonb;--> statement-breakpoint
ALTER TABLE "repo_targets" ALTER COLUMN "probe_notes" SET DEFAULT '[]'::jsonb;