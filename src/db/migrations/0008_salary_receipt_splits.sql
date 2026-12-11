CREATE TABLE "salary_receipt_splits" (
	"salary_receipt_id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "salary_receipt_splits" ADD CONSTRAINT "salary_receipt_splits_salary_receipt_id_salary_receipts_id_fk" FOREIGN KEY ("salary_receipt_id") REFERENCES "public"."salary_receipts"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "salary_receipt_splits" ADD CONSTRAINT "salary_receipt_splits_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "salary_receipt_splits" ENABLE ROW LEVEL SECURITY;
