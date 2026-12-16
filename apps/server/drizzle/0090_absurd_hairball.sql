ALTER TABLE "git_pushes" DROP CONSTRAINT "git_pushes_via_check";--> statement-breakpoint
ALTER TABLE "git_pushes" ADD CONSTRAINT "git_pushes_via_check" CHECK (via in ('proxy', 'runner', 'computer'));