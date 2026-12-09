-- Least-privilege role for the API on Supabase. Run as the postgres user in the SQL editor
-- after migrations, and again after any migration that adds a table. Safe to re-run.
--
-- Replace the password placeholder before running; never commit the real one.
-- Then turn off the Data API (Project Settings > API) and connect the API through the pooler
-- as paysplit_api.

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'paysplit_api') THEN
    CREATE ROLE paysplit_api LOGIN PASSWORD 'CHANGE_ME' NOSUPERUSER NOCREATEDB NOCREATEROLE;
  END IF;
END $$;

GRANT USAGE ON SCHEMA public TO paysplit_api;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO paysplit_api;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO paysplit_api;
-- History tables are append-only for the API (their triggers also refuse it).
REVOKE UPDATE, DELETE ON ledger_transactions, ledger_entries, audit_events FROM paysplit_api;

-- RLS stays on with deny-by-default for everyone else (anon, authenticated). The API role gets
-- one explicit policy per table; per-user scoping is enforced in the API's repositories.
-- Append-only tables still reject UPDATE and DELETE through their triggers.
DO $$
DECLARE
  t text;
BEGIN
  FOR t IN
    SELECT tablename FROM pg_tables
     WHERE schemaname = 'public' AND tablename <> '__drizzle_migrations'
  LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS paysplit_api_all ON public.%I', t);
    EXECUTE format(
      'CREATE POLICY paysplit_api_all ON public.%I TO paysplit_api USING (true) WITH CHECK (true)',
      t
    );
  END LOOP;
END $$;

-- Supabase's Data API roles get nothing.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON ALL TABLES IN SCHEMA public FROM anon, authenticated;
  END IF;
END $$;
