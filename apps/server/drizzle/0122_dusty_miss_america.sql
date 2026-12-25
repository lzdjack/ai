CREATE TABLE "ai_offer_answers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"topic" text NOT NULL,
	"answered_by" uuid NOT NULL,
	"yes" boolean NOT NULL,
	"answered_at" timestamp with time zone NOT NULL,
	"rev" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "ai_offer_answers_ws_id_key" UNIQUE("workspace_id","id"),
	CONSTRAINT "ai_offer_answers_key" UNIQUE("workspace_id","kind","topic"),
	CONSTRAINT "ai_offer_answers_kind_check" CHECK (kind in ('share', 'skill', 'together'))
);
--> statement-breakpoint
ALTER TABLE "memory_items" ADD COLUMN "lesson_id" uuid;--> statement-breakpoint
ALTER TABLE "ai_offer_answers" ADD CONSTRAINT "ai_offer_answers_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_offer_answers" ADD CONSTRAINT "ai_offer_answers_answered_by_users_id_fk" FOREIGN KEY ("answered_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "memory_items" ADD CONSTRAINT "memory_items_lesson_fk" FOREIGN KEY ("workspace_id","lesson_id") REFERENCES "public"."shared_lessons"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "memory_items_lesson_idx" ON "memory_items" USING btree ("lesson_id");