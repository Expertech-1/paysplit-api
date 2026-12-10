CREATE TYPE "public"."kyc_failure" AS ENUM('identity_not_verified', 'liveness_failed');--> statement-breakpoint
CREATE TYPE "public"."kyc_id_type" AS ENUM('bvn', 'nin');--> statement-breakpoint
CREATE TYPE "public"."kyc_status" AS ENUM('in_progress', 'action_required', 'approved');--> statement-breakpoint
CREATE TABLE "kyc_verifications" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"country" text NOT NULL,
	"provider" text NOT NULL,
	"status" "kyc_status" NOT NULL,
	"id_type" "kyc_id_type",
	"id_last4" text,
	"identity_reference" text,
	"identity_verified_at" timestamp with time zone,
	"liveness_reference" text,
	"liveness_verified_at" timestamp with time zone,
	"last_failure" "kyc_failure",
	"approved_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "kyc_verifications_id_last4_check" CHECK ("kyc_verifications"."id_last4" ~ '^[0-9]{4}$'),
	CONSTRAINT "kyc_verifications_approved_check" CHECK ("kyc_verifications"."status" <> 'approved' or ("kyc_verifications"."identity_verified_at" is not null and "kyc_verifications"."liveness_verified_at" is not null and "kyc_verifications"."approved_at" is not null))
);
--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "country" text;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "phone_number" text;--> statement-breakpoint
ALTER TABLE "kyc_verifications" ADD CONSTRAINT "kyc_verifications_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
-- Deny by default: only the API role gets a policy (src/db/app-role.ts).
ALTER TABLE "kyc_verifications" ENABLE ROW LEVEL SECURITY;
