ALTER TABLE "users" ADD COLUMN "theme_id" text;--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_locale_check" CHECK (locale in ('system', 'zh-CN', 'en-US'));