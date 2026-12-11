import { sql } from 'drizzle-orm';
import type { Express } from 'express';
import request from 'supertest';
import { afterAll, beforeEach } from 'vitest';
import { createVerificationRouter } from '../../src/adapters/router.js';
import { createApp } from '../../src/app.js';
import { createDatabase, type Database } from '../../src/db/client.js';
import { outboxMessages } from '../../src/db/schema/index.js';
import { createAccessTokenSigner } from '../../src/lib/access-tokens.js';
import { createLogger } from '../../src/lib/logger.js';
import { FakeVerificationProvider } from './fake-verification-provider.js';
import { testEnv } from './test-env.js';

export interface TestContext {
  app: Express;
  db: Database;
  /** The Nigerian KYC provider; script its answers per test. */
  verification: FakeVerificationProvider;
}

const TABLES = [
  'ledger_entries',
  'ledger_transactions',
  'ledger_accounts',
  'audit_events',
  'kyc_verifications',
  'outbox_messages',
  'one_time_tokens',
  'sessions',
  'users',
];

/**
 * One app and pool per test file, with every table emptied before each test. Call at the top
 * level of a test file.
 */
export function useTestApp(overrides: NodeJS.ProcessEnv = {}): TestContext {
  const env = testEnv(overrides);
  const { db, pool } = createDatabase(env);
  const verification = new FakeVerificationProvider();
  const verificationRouter = createVerificationRouter({ NG: verification });
  const context = { db, verification } as TestContext;

  beforeEach(async () => {
    await db.execute(sql.raw(`TRUNCATE ${TABLES.join(', ')} RESTART IDENTITY CASCADE`));
    // A fresh app per test also resets the in-memory rate limit counters.
    const signer = await createAccessTokenSigner(env);
    verification.reset();
    context.app = createApp({ env, db, logger: createLogger(env), signer, verificationRouter });
  });

  afterAll(async () => {
    await pool.end();
  });

  return context;
}

export const PASSWORD = 'correct horse battery staple';

export interface TestUser {
  firstName: string;
  lastName: string;
  email: string;
  password: string;
}

export function newUser(overrides: Partial<TestUser> = {}): TestUser {
  return {
    firstName: 'Ada',
    lastName: 'Okafor',
    email: 'ada@example.com',
    password: PASSWORD,
    ...overrides,
  };
}

/** The single-use token from the latest queued email to this address whose link uses `path`. */
export async function tokenFromEmail(db: Database, to: string, path: string): Promise<string> {
  const rows = await db.select().from(outboxMessages).orderBy(outboxMessages.createdAt);
  const pattern = new RegExp(`${path}\\?token=([^\\s]+)`);
  const tokens = rows
    .filter((row) => row.payload?.to === to)
    .map((row) => pattern.exec(String(row.payload?.text))?.[1])
    .filter((token): token is string => token !== undefined);
  const token = tokens.at(-1);
  if (!token) throw new Error(`No ${path} email for ${to}`);
  return decodeURIComponent(token);
}

export async function registerAndVerify(context: TestContext, user = newUser()): Promise<void> {
  await request(context.app).post('/v1/auth/register').send(user).expect(202);
  const token = await tokenFromEmail(context.db, user.email, '/verify-email');
  await request(context.app).post('/v1/auth/verify-email').send({ token }).expect(204);
}

export interface LoginResult {
  accessToken: string;
  refreshToken: string;
}

export async function login(context: TestContext, user = newUser()): Promise<LoginResult> {
  const response = await request(context.app)
    .post('/v1/auth/login')
    .send({ email: user.email, password: user.password })
    .expect(200);
  return response.body as LoginResult;
}
