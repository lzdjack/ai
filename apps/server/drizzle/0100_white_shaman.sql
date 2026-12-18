ALTER TABLE "skills" DROP CONSTRAINT "skills_kind_check";--> statement-breakpoint
ALTER TABLE "skills" ADD CONSTRAINT "skills_kind_check" CHECK (kind in ('coding', 'verify', 'card', 'layout'));