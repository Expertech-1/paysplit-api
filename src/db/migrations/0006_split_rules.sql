CREATE TYPE "public"."split_destination_type" AS ENUM('wallet', 'beneficiary');--> statement-breakpoint
CREATE TYPE "public"."split_method" AS ENUM('fixed', 'percentage');--> statement-breakpoint
CREATE TYPE "public"."split_rule_status" AS ENUM('draft', 'active', 'paused');--> statement-breakpoint
CREATE TABLE "split_rules" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"name" text NOT NULL,
	"destination_type" "split_destination_type" NOT NULL,
	"wallet_id" uuid,
	"beneficiary_id" uuid,
	"method" "split_method" NOT NULL,
	"amount_minor" bigint,
	"basis_points" integer,
	"currency" char(3) NOT NULL,
	"priority" integer NOT NULL,
	"status" "split_rule_status" DEFAULT 'draft' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "split_rules_destination_check" CHECK (("split_rules"."destination_type" = 'wallet' and "split_rules"."wallet_id" is not null and "split_rules"."beneficiary_id" is null) or ("split_rules"."destination_type" = 'beneficiary' and "split_rules"."beneficiary_id" is not null and "split_rules"."wallet_id" is null)),
	CONSTRAINT "split_rules_allocation_check" CHECK (("split_rules"."method" = 'fixed' and "split_rules"."amount_minor" > 0 and "split_rules"."basis_points" is null) or ("split_rules"."method" = 'percentage' and "split_rules"."basis_points" between 1 and 10000 and "split_rules"."amount_minor" is null)),
	CONSTRAINT "split_rules_priority_check" CHECK ("split_rules"."priority" between 1 and 10),
	CONSTRAINT "split_rules_currency_check" CHECK ("split_rules"."currency" ~ '^[A-Z]{3}$')
);
--> statement-breakpoint
ALTER TABLE "split_rules" ADD CONSTRAINT "split_rules_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "split_rules" ADD CONSTRAINT "split_rules_wallet_id_wallets_id_fk" FOREIGN KEY ("wallet_id") REFERENCES "public"."wallets"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "split_rules" ADD CONSTRAINT "split_rules_beneficiary_id_beneficiaries_id_fk" FOREIGN KEY ("beneficiary_id") REFERENCES "public"."beneficiaries"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "split_rules_user_id_idx" ON "split_rules" USING btree ("user_id","priority","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "split_rules_wallet_key" ON "split_rules" USING btree ("wallet_id") WHERE "split_rules"."deleted_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "split_rules_beneficiary_key" ON "split_rules" USING btree ("beneficiary_id") WHERE "split_rules"."deleted_at" is null;--> statement-breakpoint
-- Deny by default: only the API role gets a policy (src/db/app-role.ts).
ALTER TABLE "split_rules" ENABLE ROW LEVEL SECURITY;
