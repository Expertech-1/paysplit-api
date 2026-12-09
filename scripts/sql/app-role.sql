-- Least-privilege login role for the API on Supabase. Run once, as the postgres user, in the
-- SQL editor. Safe to re-run. Replace the password placeholder first and never commit the
-- real one.
--
-- Its table grants and RLS policies are not set here: every migration run (pnpm db:migrate)
-- refreshes them through src/db/app-role.ts, so tables added later are covered too.

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'paysplit_api') THEN
    CREATE ROLE paysplit_api LOGIN PASSWORD 'CHANGE_ME' NOSUPERUSER NOCREATEDB NOCREATEROLE;
  END IF;
END $$;
