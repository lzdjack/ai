ALTER TABLE "ui_layouts" DROP CONSTRAINT "ui_layouts_slot_check";--> statement-breakpoint
ALTER TABLE "tickets" ADD COLUMN "item_fields" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
CREATE INDEX "tickets_item_fields_idx" ON "tickets" USING gin ("item_fields" jsonb_path_ops);--> statement-breakpoint
CREATE INDEX "tickets_kind_idx" ON "tickets" USING btree ("workspace_id","kind","updated_at");--> statement-breakpoint
ALTER TABLE "ui_layouts" ADD CONSTRAINT "ui_layouts_slot_check" CHECK (slot in ('board','ticket_side','ai_side','item_page') or slot ~ '^item_page:(bug|requirement|[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12})$' or slot ~ '^ext:[a-z][a-z0-9-]{1,62}:[a-z][a-z0-9_-]{0,62}$');