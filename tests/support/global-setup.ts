import { runMigrations } from '../../src/db/migrate.js';
import { TEST_DATABASE_URL } from './test-env.js';

export default async function setup(): Promise<void> {
  await runMigrations({ DATABASE_URL: TEST_DATABASE_URL });
}
