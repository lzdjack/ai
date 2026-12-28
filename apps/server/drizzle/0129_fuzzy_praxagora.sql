ALTER TABLE "ws_tickets" DROP CONSTRAINT "ws_tickets_channel_check";--> statement-breakpoint
ALTER TABLE "ws_tickets" ADD COLUMN "challenge" text;--> statement-breakpoint
ALTER TABLE "ws_tickets" ADD COLUMN "device" text;--> statement-breakpoint
ALTER TABLE "ws_tickets" ADD CONSTRAINT "ws_tickets_cli_login_check" CHECK (channel <> 'cli_login' or (challenge is not null and device is not null));--> statement-breakpoint
ALTER TABLE "ws_tickets" ADD CONSTRAINT "ws_tickets_channel_check" CHECK (channel in ('client', 'admin', 'admin_handoff', 'group_handoff', 'cli_login'));