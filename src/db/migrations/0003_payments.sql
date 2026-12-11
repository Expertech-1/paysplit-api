CREATE TYPE "public"."provider_event_status" AS ENUM('received', 'processed', 'ignored');--> statement-breakpoint
CREATE TYPE "public"."salary_account_status" AS ENUM('pending', 'active', 'failed');--> statement-breakpoint
CREATE TABLE "provider_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"provider" text NOT NULL,
	"event_key" text NOT NULL,
	"event_type" text NOT NULL,
	"payload" jsonb,
	"status" "provider_event_status" DEFAULT 'received' NOT NULL,
	"outcome" text,
	"deliveries" integer DEFAULT 1 NOT NULL,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	"processed_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "salary_accounts" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"provider" text NOT NULL,
	"status" "salary_account_status" NOT NULL,
	"currency" char(3) NOT NULL,
	"ledger_account_id" uuid NOT NULL,
	"customer_reference" text,
	"provider_account_id" text,
	"account_number" text,
	"account_name" text,
	"bank_name" text,
	"failure_reason" text,
	"activated_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "salary_accounts_currency_check" CHECK ("salary_accounts"."currency" ~ '^[A-Z]{3}$'),
	CONSTRAINT "salary_accounts_active_check" CHECK ("salary_accounts"."status" <> 'active' or ("salary_accounts"."account_number" is not null and "salary_accounts"."account_name" is not null and "salary_accounts"."bank_name" is not null and "salary_accounts"."activated_at" is not null))
);
--> statement-breakpoint
CREATE TABLE "salary_receipts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"provider" text NOT NULL,
	"provider_reference" text NOT NULL,
	"amount_minor" bigint NOT NULL,
	"fee_minor" bigint NOT NULL,
	"currency" char(3) NOT NULL,
	"sender_name" text,
	"sender_bank" text,
	"narration" text,
	"paid_at" timestamp with time zone NOT NULL,
	"ledger_transaction_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "salary_receipts_amount_positive" CHECK ("salary_receipts"."amount_minor" > 0),
	CONSTRAINT "salary_receipts_fee_range" CHECK ("salary_receipts"."fee_minor" >= 0 and "salary_receipts"."fee_minor" < "salary_receipts"."amount_minor"),
	CONSTRAINT "salary_receipts_currency_check" CHECK ("salary_receipts"."currency" ~ '^[A-Z]{3}$')
);
--> statement-breakpoint
ALTER TABLE "salary_accounts" ADD CONSTRAINT "salary_accounts_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "salary_accounts" ADD CONSTRAINT "salary_accounts_ledger_account_id_ledger_accounts_id_fk" FOREIGN KEY ("ledger_account_id") REFERENCES "public"."ledger_accounts"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "salary_receipts" ADD CONSTRAINT "salary_receipts_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "salary_receipts" ADD CONSTRAINT "salary_receipts_ledger_transaction_id_ledger_transactions_id_fk" FOREIGN KEY ("ledger_transaction_id") REFERENCES "public"."ledger_transactions"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "provider_events_event_key" ON "provider_events" USING btree ("provider","event_key");--> statement-breakpoint
CREATE UNIQUE INDEX "salary_accounts_customer_key" ON "salary_accounts" USING btree ("provider","customer_reference");--> statement-breakpoint
CREATE UNIQUE INDEX "salary_accounts_account_number_key" ON "salary_accounts" USING btree ("provider","account_number");--> statement-breakpoint
CREATE UNIQUE INDEX "salary_receipts_provider_reference_key" ON "salary_receipts" USING btree ("provider","provider_reference");--> statement-breakpoint
CREATE INDEX "salary_receipts_user_paid_at_idx" ON "salary_receipts" USING btree ("user_id","paid_at");--> statement-breakpoint
CREATE UNIQUE INDEX "ledger_accounts_user_salary_key" ON "ledger_accounts" USING btree ("user_id","currency") WHERE "ledger_accounts"."kind" = 'salary';--> statement-breakpoint
CREATE UNIQUE INDEX "ledger_accounts_platform_key" ON "ledger_accounts" USING btree ("kind","currency") WHERE "ledger_accounts"."user_id" is null;--> statement-breakpoint
-- Receipts are history: corrected with reversals, never edited.
CREATE TRIGGER salary_receipts_append_only
  BEFORE UPDATE OR DELETE ON salary_receipts
  FOR EACH ROW EXECUTE FUNCTION reject_mutation();
--> statement-breakpoint
-- Deny by default: only the API role gets a policy (src/db/app-role.ts).
ALTER TABLE "salary_accounts" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "salary_receipts" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "provider_events" ENABLE ROW LEVEL SECURITY;
