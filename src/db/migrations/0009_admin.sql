CREATE TYPE "public"."salary_receipt_origin" AS ENUM('collection_account', 'admin_test');--> statement-breakpoint
CREATE TYPE "public"."admin_pay_in_status" AS ENUM('queued', 'pending', 'confirmed', 'failed');--> statement-breakpoint
ALTER TYPE "public"."split_trigger" ADD VALUE 'admin_test';--> statement-breakpoint
CREATE TABLE "admin_pay_ins" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"admin_user_id" uuid NOT NULL,
	"idempotency_key" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"provider" text NOT NULL,
	"amount_minor" bigint NOT NULL,
	"currency" char(3) NOT NULL,
	"status" "admin_pay_in_status" DEFAULT 'queued' NOT NULL,
	"failure_reason" text,
	"salary_receipt_id" uuid,
	"submitted_at" timestamp with time zone,
	"confirmed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "admin_pay_ins_amount_positive" CHECK ("admin_pay_ins"."amount_minor" > 0),
	CONSTRAINT "admin_pay_ins_currency_check" CHECK ("admin_pay_ins"."currency" ~ '^[A-Z]{3}$'),
	CONSTRAINT "admin_pay_ins_confirmed_check" CHECK (("admin_pay_ins"."status" = 'confirmed') = ("admin_pay_ins"."salary_receipt_id" is not null and "admin_pay_ins"."confirmed_at" is not null)),
	CONSTRAINT "admin_pay_ins_failed_check" CHECK (("admin_pay_ins"."status" = 'failed') = ("admin_pay_ins"."failure_reason" is not null))
);
--> statement-breakpoint
ALTER TABLE "split_executions" DROP CONSTRAINT "split_executions_trigger_check";--> statement-breakpoint
ALTER TABLE "salary_receipts" ADD COLUMN "origin" "salary_receipt_origin" DEFAULT 'collection_account' NOT NULL;--> statement-breakpoint
ALTER TABLE "admin_pay_ins" ADD CONSTRAINT "admin_pay_ins_admin_user_id_users_id_fk" FOREIGN KEY ("admin_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "admin_pay_ins" ADD CONSTRAINT "admin_pay_ins_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "admin_pay_ins" ADD CONSTRAINT "admin_pay_ins_salary_receipt_id_salary_receipts_id_fk" FOREIGN KEY ("salary_receipt_id") REFERENCES "public"."salary_receipts"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "admin_pay_ins_idempotency_key" ON "admin_pay_ins" USING btree ("admin_user_id","idempotency_key");--> statement-breakpoint
CREATE UNIQUE INDEX "admin_pay_ins_salary_receipt_key" ON "admin_pay_ins" USING btree ("salary_receipt_id");--> statement-breakpoint
CREATE INDEX "admin_pay_ins_created_at_idx" ON "admin_pay_ins" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "admin_pay_ins_user_id_idx" ON "admin_pay_ins" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "split_executions_salary_receipt_key" ON "split_executions" USING btree ("salary_receipt_id");--> statement-breakpoint
ALTER TABLE "split_executions" ADD CONSTRAINT "split_executions_trigger_check" CHECK (("split_executions"."trigger"::text in ('automatic', 'admin_test') and "split_executions"."salary_receipt_id" is not null) or ("split_executions"."trigger"::text = 'manual' and "split_executions"."idempotency_key" is not null));--> statement-breakpoint
ALTER TABLE "admin_pay_ins" ENABLE ROW LEVEL SECURITY;
