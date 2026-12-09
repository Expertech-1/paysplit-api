import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { loadDatabaseEnv, type DatabaseEnv } from '../config/env.js';
import { APP_ROLE, grantAppRole } from './app-role.js';
import { createDatabase } from './client.js';

/**
 * Applies pending migrations, then refreshes the API role's grants so new tables are covered.
 * Safe to run repeatedly: applied migrations are skipped and the grants are idempotent.
 * Connect as the tables' owner; the API's own role cannot change the schema.
 */
export async function runMigrations(
  env: Pick<DatabaseEnv, 'DATABASE_URL' | 'DATABASE_CA_CERT'>,
): Promise<{ appRoleGranted: boolean }> {
  const { db, pool } = createDatabase({ ...env, DATABASE_POOL_MAX: 1 });
  try {
    await migrate(db, { migrationsFolder: path.resolve(process.cwd(), 'src/db/migrations') });
    return { appRoleGranted: await grantAppRole(db) };
  } finally {
    await pool.end();
  }
}

const isEntryPoint = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isEntryPoint) {
  const { appRoleGranted } = await runMigrations(loadDatabaseEnv());
  process.stdout.write(
    appRoleGranted
      ? `Migrations applied. Grants for ${APP_ROLE} refreshed.\n`
      : `Migrations applied. Role ${APP_ROLE} does not exist, so no grants were changed.\n`,
  );
}
