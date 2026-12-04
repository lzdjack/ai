ALTER TABLE "tickets" ADD COLUMN "source_recalled_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "tickets" ADD COLUMN "source_recall_kind" text;--> statement-breakpoint
ALTER TABLE "tickets" ADD COLUMN "source_recall_kept_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "tickets" ADD COLUMN "source_recall_kept_by" uuid;--> statement-breakpoint
ALTER TABLE "tickets" ADD CONSTRAINT "tickets_source_recall_kept_by_users_id_fk" FOREIGN KEY ("source_recall_kept_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tickets" ADD CONSTRAINT "tickets_recall_kind_check" CHECK (source_recall_kind in ('recalled', 'closed'));