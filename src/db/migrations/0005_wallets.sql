CREATE TYPE "public"."wallet_category" AS ENUM('savings', 'emergency', 'rent', 'education', 'travel', 'business', 'other');--> statement-breakpoint
CREATE TABLE "wallets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"name" text NOT NULL,
	"category" "wallet_category" NOT NULL,
	"currency" char(3) NOT NULL,
	"target_minor" bigint,
	"ledger_account_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "wallets_target_positive" CHECK ("wallets"."target_minor" is null or "wallets"."target_minor" > 0),
	CONSTRAINT "wallets_currency_check" CHECK ("wallets"."currency" ~ '^[A-Z]{3}$')
);
--> statement-breakpoint
ALTER TABLE "wallets" ADD CONSTRAINT "wallets_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wallets" ADD CONSTRAINT "wallets_ledger_account_id_ledger_accounts_id_fk" FOREIGN KEY ("ledger_account_id") REFERENCES "public"."ledger_accounts"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "wallets_user_id_idx" ON "wallets" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "wallets_ledger_account_key" ON "wallets" USING btree ("ledger_account_id");--> statement-breakpoint
-- Deny by default: only the API role gets a policy (src/db/app-role.ts).
ALTER TABLE "wallets" ENABLE ROW LEVEL SECURITY;
