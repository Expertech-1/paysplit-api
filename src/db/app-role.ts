import { sql } from 'drizzle-orm';
import type { Database } from './client.js';

/** The least-privilege login role the API connects as in production (created once by hand). */
export const APP_ROLE = 'paysplit_api';

/**
 * Gives the API role exactly what it needs on every table in `public`: read and write rows,
 * except UPDATE and DELETE on the append-only history tables, through one RLS policy per table.
 * Supabase's Data API roles get nothing. Runs after every migration so new tables are covered.
 * Idempotent. Returns false, changing nothing, where the role does not exist (local, CI).
 */
export async function grantAppRole(db: Database): Promise<boolean> {
  return db.transaction(async (tx) => {
    const roles = await tx.execute(sql`select 1 from pg_roles where rolname = ${APP_ROLE}`);
    if (roles.rows.length === 0) return false;

    await tx.execute(sql`grant usage on schema public to paysplit_api`);
    await tx.execute(
      sql`grant select, insert, update, delete on all tables in schema public to paysplit_api`,
    );
    await tx.execute(sql`grant usage, select on all sequences in schema public to paysplit_api`);
    await tx.execute(
      sql`revoke update, delete on ledger_transactions, ledger_entries, audit_events, salary_receipts, salary_receipt_splits from paysplit_api`,
    );
    await tx.execute(sql`
      do $$
      declare
        t text;
      begin
        for t in select tablename from pg_tables where schemaname = 'public' loop
          execute format('alter table public.%I enable row level security', t);
          execute format('drop policy if exists paysplit_api_all on public.%I', t);
          execute format(
            'create policy paysplit_api_all on public.%I to paysplit_api using (true) with check (true)',
            t
          );
        end loop;
      end $$`);
    await tx.execute(sql`
      do $$
      begin
        if exists (select 1 from pg_roles where rolname = 'anon') then
          revoke all on all tables in schema public from anon, authenticated;
        end if;
      end $$`);
    return true;
  });
}
