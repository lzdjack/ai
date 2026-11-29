CREATE TABLE "eval_cases" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"ticket_id" uuid NOT NULL,
	"round_id" uuid NOT NULL,
	"round_no" integer NOT NULL,
	"label" text NOT NULL,
	"reject_cause" text,
	"ticket_snapshot" jsonb NOT NULL,
	"repos" jsonb NOT NULL,
	"repro" jsonb NOT NULL,
	"review" jsonb,
	"risk_level" text,
	"model" text,
	"skills_snapshot" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"rev" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "eval_cases_ws_id_key" UNIQUE("workspace_id","id"),
	CONSTRAINT "eval_cases_round_key" UNIQUE("round_id"),
	CONSTRAINT "eval_cases_label_check" CHECK (label in ('approved', 'rejected')),
	CONSTRAINT "eval_cases_cause_check" CHECK (reject_cause in ('code_rejected', 'test_rejected', 'mr_rejected'))
);
--> statement-breakpoint
ALTER TABLE "eval_cases" ADD CONSTRAINT "eval_cases_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "eval_cases" ADD CONSTRAINT "eval_cases_project_fk" FOREIGN KEY ("workspace_id","project_id") REFERENCES "public"."projects"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "eval_cases" ADD CONSTRAINT "eval_cases_ticket_fk" FOREIGN KEY ("workspace_id","ticket_id") REFERENCES "public"."tickets"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "eval_cases" ADD CONSTRAINT "eval_cases_round_fk" FOREIGN KEY ("workspace_id","round_id") REFERENCES "public"."rounds"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "eval_cases_project_idx" ON "eval_cases" USING btree ("project_id","created_at");