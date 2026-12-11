CREATE TYPE "public"."beneficiary_category" AS ENUM('family', 'personal', 'rent', 'utilities', 'education', 'bills', 'other');--> statement-breakpoint
CREATE TABLE "beneficiaries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"name" text NOT NULL,
	"category" "beneficiary_category" NOT NULL,
	"bank_code" text NOT NULL,
	"bank_name" text NOT NULL,
	"account_number" text NOT NULL,
	"account_name" text NOT NULL,
	"narration" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "beneficiaries_account_number_check" CHECK ("beneficiaries"."account_number" ~ '^[0-9]{10}$')
);
--> statement-breakpoint
ALTER TABLE "beneficiaries" ADD CONSTRAINT "beneficiaries_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "beneficiaries_user_id_idx" ON "beneficiaries" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "beneficiaries_user_account_key" ON "beneficiaries" USING btree ("user_id","bank_code","account_number") WHERE "beneficiaries"."deleted_at" is null;--> statement-breakpoint
-- Deny by default: only the API role gets a policy (src/db/app-role.ts).
ALTER TABLE "beneficiaries" ENABLE ROW LEVEL SECURITY;
