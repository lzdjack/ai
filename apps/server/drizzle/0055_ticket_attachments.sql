ALTER TABLE "evidences" DROP CONSTRAINT "evidences_kind_check";--> statement-breakpoint
ALTER TABLE "evidences" ALTER COLUMN "node_run_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "evidences" ADD COLUMN "uploaded_by" uuid;--> statement-breakpoint
ALTER TABLE "reviews" ADD COLUMN "attachments" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "evidences" ADD CONSTRAINT "evidences_uploaded_by_users_id_fk" FOREIGN KEY ("uploaded_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "evidences" ADD CONSTRAINT "evidences_attachment_check" CHECK ((kind = 'attachment') = (node_run_id is null) and (kind = 'attachment') = (uploaded_by is not null));--> statement-breakpoint
ALTER TABLE "evidences" ADD CONSTRAINT "evidences_kind_check" CHECK (kind in ('screenshot', 'diff', 'log', 'video', 'replay', 'trace', 'attachment'));