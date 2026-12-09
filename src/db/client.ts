import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import type { Env } from '../config/env.js';
import * as schema from './schema/index.js';

export type Database = NodePgDatabase<typeof schema>;
/** A database handle or an open transaction: repositories accept either. */
export type Executor = Pick<Database, 'select' | 'insert' | 'update' | 'delete' | 'execute'>;

export interface DatabaseConnection {
  db: Database;
  pool: pg.Pool;
}

export function createDatabase(
  env: Pick<Env, 'DATABASE_URL' | 'DATABASE_POOL_MAX' | 'DATABASE_CA_CERT'>,
): DatabaseConnection {
  const pool = new pg.Pool({
    connectionString: env.DATABASE_URL,
    max: env.DATABASE_POOL_MAX,
    // Verify the server's certificate and host name against the given CA.
    ssl: env.DATABASE_CA_CERT ? { ca: env.DATABASE_CA_CERT, rejectUnauthorized: true } : undefined,
  });
  return { db: drizzle(pool, { schema }), pool };
}
