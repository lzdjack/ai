ALTER TABLE "collect_unmatched_items" DROP CONSTRAINT "collect_unmatched_items_status_check";--> statement-breakpoint
ALTER TABLE "connectors" ADD COLUMN "ticket_fields" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "connectors" ADD COLUMN "field_unmatched" text DEFAULT 'queue' NOT NULL;--> statement-breakpoint
ALTER TABLE "tickets" ADD COLUMN "source_fields" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "tickets" ADD COLUMN "source_fields_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "triggers" ADD COLUMN "field_conditions" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
CREATE INDEX "tickets_source_fields_idx" ON "tickets" USING gin ("source_fields" jsonb_path_ops);--> statement-breakpoint
ALTER TABLE "connectors" ADD CONSTRAINT "connectors_field_unmatched_check" CHECK (field_unmatched in ('queue', 'skip'));--> statement-breakpoint
ALTER TABLE "collect_unmatched_items" ADD CONSTRAINT "collect_unmatched_items_status_check" CHECK (status in ('unassigned', 'multi_matched', 'field_unmatched', 'skipped_transient', 'resolved', 'archived'));