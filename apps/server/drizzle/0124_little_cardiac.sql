ALTER TABLE "platform_confirms" DROP CONSTRAINT "platform_confirms_ticket_key";--> statement-breakpoint
ALTER TABLE "ticket_requests" DROP CONSTRAINT "ticket_requests_status_check";--> statement-breakpoint
ALTER TABLE "platform_confirms" ADD COLUMN "external_id" text NOT NULL;--> statement-breakpoint
ALTER TABLE "ticket_requests" ADD COLUMN "joined_to" uuid;--> statement-breakpoint
ALTER TABLE "ticket_requests" ADD COLUMN "same" jsonb;--> statement-breakpoint
ALTER TABLE "ai_settings" ADD COLUMN "join_same" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "ticket_requests" ADD CONSTRAINT "ticket_requests_joined_to_fk" FOREIGN KEY ("workspace_id","joined_to") REFERENCES "public"."ticket_requests"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ticket_requests_joined_to_idx" ON "ticket_requests" USING btree ("workspace_id","joined_to") WHERE joined_to is not null;--> statement-breakpoint
CREATE INDEX "ticket_requests_ticket_idx" ON "ticket_requests" USING btree ("workspace_id","ticket_id") WHERE ticket_id is not null;--> statement-breakpoint
ALTER TABLE "platform_confirms" ADD CONSTRAINT "platform_confirms_ticket_key" UNIQUE("ticket_id","connector_id","external_id");--> statement-breakpoint
ALTER TABLE "ticket_requests" ADD CONSTRAINT "ticket_requests_joined_check" CHECK ((status = 'joined') = (joined_to is not null));--> statement-breakpoint
ALTER TABLE "ticket_requests" ADD CONSTRAINT "ticket_requests_status_check" CHECK (status in ('finding', 'asking', 'waiting', 'ticketed', 'joined', 'archived'));