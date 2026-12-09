-- Integrity rules the database enforces on its own, so no code path can bypass them.

-- 1. Append-only tables: history is corrected with new rows, never edited or deleted.
CREATE OR REPLACE FUNCTION reject_mutation() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% is append-only: % is not allowed', TG_TABLE_NAME, TG_OP
    USING ERRCODE = 'restrict_violation';
END;
$$;
--> statement-breakpoint
CREATE TRIGGER ledger_entries_append_only
  BEFORE UPDATE OR DELETE ON ledger_entries
  FOR EACH ROW EXECUTE FUNCTION reject_mutation();
--> statement-breakpoint
CREATE TRIGGER ledger_transactions_append_only
  BEFORE UPDATE OR DELETE ON ledger_transactions
  FOR EACH ROW EXECUTE FUNCTION reject_mutation();
--> statement-breakpoint
CREATE TRIGGER audit_events_append_only
  BEFORE UPDATE OR DELETE ON audit_events
  FOR EACH ROW EXECUTE FUNCTION reject_mutation();
--> statement-breakpoint

-- 2. Double entry: checked at COMMIT, after every entry of the transaction is inserted.
--    Each transaction needs at least two entries, all in the transaction's currency and the
--    account's currency, summing to zero.
CREATE OR REPLACE FUNCTION assert_ledger_transaction_balanced() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  entry_count integer;
  entry_sum numeric;
  currency_mismatches integer;
BEGIN
  SELECT count(*), coalesce(sum(e.amount_minor), 0),
         count(*) FILTER (WHERE e.currency <> t.currency OR a.currency <> t.currency)
    INTO entry_count, entry_sum, currency_mismatches
    FROM ledger_entries e
    JOIN ledger_transactions t ON t.id = e.transaction_id
    JOIN ledger_accounts a ON a.id = e.account_id
   WHERE e.transaction_id = NEW.transaction_id;

  IF entry_count < 2 THEN
    RAISE EXCEPTION 'ledger transaction % needs at least two entries', NEW.transaction_id
      USING ERRCODE = 'check_violation';
  END IF;
  IF entry_sum <> 0 THEN
    RAISE EXCEPTION 'ledger transaction % does not balance (sum %)', NEW.transaction_id, entry_sum
      USING ERRCODE = 'check_violation';
  END IF;
  IF currency_mismatches > 0 THEN
    RAISE EXCEPTION 'ledger transaction % mixes currencies', NEW.transaction_id
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END;
$$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER ledger_entries_balanced
  AFTER INSERT ON ledger_entries
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION assert_ledger_transaction_balanced();
--> statement-breakpoint

-- 3. Row level security on, with no policies: deny by default for every role that does not
--    own the tables or bypass RLS (on Supabase that shuts out the anon and authenticated
--    roles used by the Data API). The API's own role is set up in scripts/sql/app-role.sql.
ALTER TABLE users ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE sessions ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE one_time_tokens ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE audit_events ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE outbox_messages ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE ledger_accounts ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE ledger_transactions ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE ledger_entries ENABLE ROW LEVEL SECURITY;
