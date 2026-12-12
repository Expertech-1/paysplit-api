import { sql } from 'drizzle-orm';
import type { Express } from 'express';
import request from 'supertest';
import { afterAll, beforeEach } from 'vitest';
import { createVerificationRouter } from '../../src/adapters/router.js';
import { createApp, createServices, type AppServices } from '../../src/app.js';
import { createDatabase, type Database } from '../../src/db/client.js';
import { outboxMessages } from '../../src/db/schema/index.js';
import { createAccessTokenSigner } from '../../src/lib/access-tokens.js';
import { createOutboxWorker } from '../../src/jobs/outbox-worker.js';
import { createPaymentOutboxHandlers } from '../../src/jobs/payment-handlers.js';
import { createLogger } from '../../src/lib/logger.js';
import { FakePaymentProvider } from './fake-payment-provider.js';
import { FakeVerificationProvider } from './fake-verification-provider.js';
import { testEnv } from './test-env.js';

export interface TestContext {
  app: Express;
  db: Database;
  /** The Nigerian KYC provider; script its answers per test. */
  verification: FakeVerificationProvider;
  /** The Nigerian payment provider; script its answers per test. */
  payments: FakePaymentProvider;
  services: AppServices;
  /**
   * Runs queued payment work (account checks, webhooks) until none is due, as if `aheadMs` had
   * passed.
   */
  runPaymentJobs(aheadMs?: number): Promise<void>;
}

const TABLES = [
  'admin_pay_ins',
  'transfers',
  'split_allocations',
  'split_executions',
  'split_rules',
  'wallets',
  'beneficiaries',
  'salary_receipt_splits',
  'salary_receipts',
  'salary_accounts',
  'provider_events',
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
  const payments = new FakePaymentProvider();
  const logger = createLogger(env);
  const context = { db, verification, payments } as TestContext;
  context.runPaymentJobs = async (aheadMs = 0) => {
    const worker = createOutboxWorker({
      db,
      logger,
      // Postgres stamps available_at with microseconds; run a second ahead so it is due.
      now: () => new Date(Date.now() + 1_000 + aheadMs),
      handlers: createPaymentOutboxHandlers({
        db,
        logger,
        provider: payments,
        salaryAccountService: context.services.salaryAccountService,
        splitsService: context.services.splitsService,
        transfersService: requireTransfers(context.services),
        adminPayInsService: context.services.adminPayInsService,
      }),
    });
    while ((await worker.runOnce()) > 0);
  };

  beforeEach(async () => {
    await db.execute(sql.raw(`TRUNCATE ${TABLES.join(', ')} RESTART IDENTITY CASCADE`));
    // A fresh app per test also resets the in-memory rate limit counters.
    const signer = await createAccessTokenSigner(env);
    verification.reset();
    payments.reset();
    const deps = { env, db, logger, signer, verificationRouter, paymentProvider: payments };
    context.services = createServices(deps);
    context.app = createApp(deps, context.services);
  });

  afterAll(async () => {
    await pool.end();
  });

  return context;
}

function requireTransfers(services: AppServices) {
  if (!services.transfersService) throw new Error('Tests always configure payments');
  return services.transfersService;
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

const JPEG_BASE64 = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 74, 70, 73, 70]).toString('base64');

/** Registers, verifies, sets a Nigerian profile and passes KYC; returns the access token. */
export async function signUpWithApprovedKyc(
  context: TestContext,
  user = newUser(),
): Promise<string> {
  await registerAndVerify(context, user);
  const { accessToken } = await login(context, user);
  const auth = { Authorization: `Bearer ${accessToken}` };
  await request(context.app)
    .put('/v1/me/profile')
    .set(auth)
    .send({ country: 'NG', phoneNumber: '08031234567' })
    .expect(200);
  await request(context.app)
    .post('/v1/kyc/identity')
    .set(auth)
    .send({ idType: 'bvn', idNumber: '54651333604' })
    .expect(200);
  await request(context.app)
    .post('/v1/kyc/liveness')
    .set(auth)
    .send({ selfie: `data:image/jpeg;base64,${JPEG_BASE64}` })
    .expect(200);
  return accessToken;
}

/** The BVN the fake KYC provider verified for every test user. */
export const KYC_IDENTITY = { idType: 'bvn', idNumber: '54651333604' } as const;

/** Passes KYC and opens the salary account (the fake provider opens it at once). */
export async function signUpWithSalaryAccount(
  context: TestContext,
  user = newUser(),
): Promise<string> {
  const accessToken = await signUpWithApprovedKyc(context, user);
  await request(context.app)
    .post('/v1/salary-account')
    .set({ Authorization: `Bearer ${accessToken}` })
    .send(KYC_IDENTITY)
    .expect(202);
  return accessToken;
}
