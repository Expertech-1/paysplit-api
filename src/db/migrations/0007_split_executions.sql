CREATE TYPE "public"."split_allocation_status" AS ENUM('pending', 'successful', 'failed', 'skipped');--> statement-breakpoint
CREATE TYPE "public"."split_execution_status" AS ENUM('pending', 'successful', 'partially_completed', 'failed');--> statement-breakpoint
CREATE TYPE "public"."split_trigger" AS ENUM('automatic', 'manual');--> statement-breakpoint
CREATE TYPE "public"."transfer_status" AS ENUM('queued', 'pending', 'successful', 'failed', 'reversed');--> statement-breakpoint
CREATE TABLE "split_allocations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"execution_id" uuid NOT NULL,
	"rule_id" uuid NOT NULL,
	"rule_name" text NOT NULL,
	"priority" integer NOT NULL,
	"method" "split_method" NOT NULL,
	"basis_points" integer,
	"destination_type" "split_destination_type" NOT NULL,
	"wallet_id" uuid,
	"beneficiary_id" uuid,
	"destination_name" text NOT NULL,
	"currency" char(3) NOT NULL,
	"requested_minor" bigint NOT NULL,
	"allocated_minor" bigint NOT NULL,
	"available_minor" bigint NOT NULL,
	"status" "split_allocation_status" NOT NULL,
	"skip_reason" text,
	"ledger_transaction_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "split_allocations_amounts_check" CHECK ("split_allocations"."requested_minor" >= 0 and "split_allocations"."allocated_minor" >= 0 and "split_allocations"."allocated_minor" <= "split_allocations"."requested_minor"),
	CONSTRAINT "split_allocations_skip_check" CHECK (("split_allocations"."status" = 'skipped') = ("split_allocations"."skip_reason" is not null)),
	CONSTRAINT "split_allocations_currency_check" CHECK ("split_allocations"."currency" ~ '^[A-Z]{3}$')
);
--> statement-breakpoint
CREATE TABLE "split_executions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"trigger" "split_trigger" NOT NULL,
	"pay_cycle" text NOT NULL,
	"salary_receipt_id" uuid,
	"idempotency_key" uuid,
	"currency" char(3) NOT NULL,
	"base_minor" bigint NOT NULL,
	"available_minor" bigint NOT NULL,
	"status" "split_execution_status" NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone,
	CONSTRAINT "split_executions_trigger_check" CHECK (("split_executions"."trigger" = 'automatic' and "split_executions"."salary_receipt_id" is not null) or ("split_executions"."trigger" = 'manual' and "split_executions"."idempotency_key" is not null)),
	CONSTRAINT "split_executions_amounts_check" CHECK ("split_executions"."available_minor" > 0 and "split_executions"."base_minor" >= "split_executions"."available_minor"),
	CONSTRAINT "split_executions_pay_cycle_check" CHECK ("split_executions"."pay_cycle" ~ '^[0-9]{4}-[0-9]{2}$'),
	CONSTRAINT "split_executions_currency_check" CHECK ("split_executions"."currency" ~ '^[A-Z]{3}$')
);
--> statement-breakpoint
CREATE TABLE "transfers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"allocation_id" uuid NOT NULL,
	"beneficiary_id" uuid NOT NULL,
	"provider" text NOT NULL,
	"amount_minor" bigint NOT NULL,
	"currency" char(3) NOT NULL,
	"bank_code" text NOT NULL,
	"bank_name" text NOT NULL,
	"account_number" text NOT NULL,
	"account_name" text NOT NULL,
	"narration" text NOT NULL,
	"status" "transfer_status" DEFAULT 'queued' NOT NULL,
	"provider_transfer_code" text,
	"fee_minor" bigint,
	"failure_reason" text,
	"initiated_at" timestamp with time zone,
	"completed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "transfers_amount_positive" CHECK ("transfers"."amount_minor" > 0),
	CONSTRAINT "transfers_currency_check" CHECK ("transfers"."currency" ~ '^[A-Z]{3}$')
);
--> statement-breakpoint
ALTER TABLE "split_allocations" ADD CONSTRAINT "split_allocations_execution_id_split_executions_id_fk" FOREIGN KEY ("execution_id") REFERENCES "public"."split_executions"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "split_allocations" ADD CONSTRAINT "split_allocations_rule_id_split_rules_id_fk" FOREIGN KEY ("rule_id") REFERENCES "public"."split_rules"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "split_allocations" ADD CONSTRAINT "split_allocations_wallet_id_wallets_id_fk" FOREIGN KEY ("wallet_id") REFERENCES "public"."wallets"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "split_allocations" ADD CONSTRAINT "split_allocations_beneficiary_id_beneficiaries_id_fk" FOREIGN KEY ("beneficiary_id") REFERENCES "public"."beneficiaries"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "split_allocations" ADD CONSTRAINT "split_allocations_ledger_transaction_id_ledger_transactions_id_fk" FOREIGN KEY ("ledger_transaction_id") REFERENCES "public"."ledger_transactions"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "split_executions" ADD CONSTRAINT "split_executions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "split_executions" ADD CONSTRAINT "split_executions_salary_receipt_id_salary_receipts_id_fk" FOREIGN KEY ("salary_receipt_id") REFERENCES "public"."salary_receipts"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transfers" ADD CONSTRAINT "transfers_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transfers" ADD CONSTRAINT "transfers_allocation_id_split_allocations_id_fk" FOREIGN KEY ("allocation_id") REFERENCES "public"."split_allocations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transfers" ADD CONSTRAINT "transfers_beneficiary_id_beneficiaries_id_fk" FOREIGN KEY ("beneficiary_id") REFERENCES "public"."beneficiaries"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "split_allocations_execution_rule_key" ON "split_allocations" USING btree ("execution_id","rule_id");--> statement-breakpoint
CREATE INDEX "split_executions_user_id_idx" ON "split_executions" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "split_executions_automatic_key" ON "split_executions" USING btree ("user_id","pay_cycle") WHERE "split_executions"."trigger" = 'automatic';--> statement-breakpoint
CREATE UNIQUE INDEX "split_executions_idempotency_key" ON "split_executions" USING btree ("user_id","idempotency_key");--> statement-breakpoint
CREATE UNIQUE INDEX "transfers_allocation_key" ON "transfers" USING btree ("allocation_id");--> statement-breakpoint
CREATE INDEX "transfers_user_id_idx" ON "transfers" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE INDEX "transfers_beneficiary_id_idx" ON "transfers" USING btree ("beneficiary_id","created_at");--> statement-breakpoint
-- Deny by default: only the API role gets a policy (src/db/app-role.ts).
ALTER TABLE "split_executions" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "split_allocations" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "transfers" ENABLE ROW LEVEL SECURITY;
