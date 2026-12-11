import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { APP_ROLE, grantAppRole } from '../../src/db/app-role.js';
import { createDatabase, type DatabaseConnection } from '../../src/db/client.js';
import { TEST_DATABASE_URL } from '../support/test-env.js';

describe('grantAppRole', () => {
  let connection: DatabaseConnection;

  beforeAll(async () => {
    connection = createDatabase({ DATABASE_URL: TEST_DATABASE_URL, DATABASE_POOL_MAX: 1 });
    await connection.db.execute(sql`
      do $$
      begin
        if not exists (select 1 from pg_roles where rolname = 'paysplit_api') then
          create role paysplit_api nologin;
        end if;
      end $$`);
  });

  afterAll(async () => {
    await connection.pool.end();
  });

  async function hasPrivilege(table: string, privilege: string): Promise<boolean> {
    const result = await connection.db.execute<{ allowed: boolean }>(
      sql`select has_table_privilege(${APP_ROLE}, ${table}, ${privilege}) as allowed`,
    );
    return result.rows[0]?.allowed ?? false;
  }

  it('grants row access, keeps history tables append-only, and is idempotent', async () => {
    expect(await grantAppRole(connection.db)).toBe(true);
    expect(await grantAppRole(connection.db)).toBe(true);

    expect(await hasPrivilege('users', 'UPDATE')).toBe(true);
    expect(await hasPrivilege('ledger_entries', 'INSERT')).toBe(true);
    expect(await hasPrivilege('ledger_entries', 'UPDATE')).toBe(false);
    expect(await hasPrivilege('audit_events', 'DELETE')).toBe(false);
    expect(await hasPrivilege('salary_receipts', 'INSERT')).toBe(true);
    expect(await hasPrivilege('salary_receipts', 'UPDATE')).toBe(false);

    const unpoliced = await connection.db.execute(sql`
      select t.tablename from pg_tables t
       where t.schemaname = 'public'
         and not exists (select 1 from pg_policies p
                          where p.tablename = t.tablename and p.policyname = 'paysplit_api_all')`);
    expect(unpoliced.rows).toEqual([]);
  });
});
