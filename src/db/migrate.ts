import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { z } from 'zod';
import { createDatabase } from './client.js';

/** Applies pending migrations. Safe to run repeatedly: applied migrations are skipped. */
export async function runMigrations(databaseUrl: string): Promise<void> {
  const { db, pool } = createDatabase({ DATABASE_URL: databaseUrl, DATABASE_POOL_MAX: 1 });
  try {
    await migrate(db, { migrationsFolder: path.resolve(process.cwd(), 'src/db/migrations') });
  } finally {
    await pool.end();
  }
}

const isEntryPoint = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isEntryPoint) {
  const databaseUrl = z
    .url()
    .parse(process.env.DATABASE_URL, { error: () => 'DATABASE_URL is required' });
  await runMigrations(databaseUrl);
  process.stdout.write('Migrations applied.\n');
}
