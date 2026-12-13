import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import {
  adminPayIns,
  auditEvents,
  outboxMessages,
  providerEvents,
  salaryAccounts,
  salaryReceipts,
  splitExecutions,
  users,
} from '../../src/db/schema/index.js';
import { seedAdmin } from '../../src/modules/admin/seed-admin.js';
import { checkoutUrl } from '../support/fake-payment-provider.js';
import { deliverWebhook, salaryPaymentBody, webhookBody } from '../support/hepaid-webhooks.js';
import {
  login,
  newUser,
  PASSWORD,
  registerAndVerify,
  signUpWithSalaryAccount,
  useTestApp,
} from '../support/test-app.js';

const ctx = useTestApp();

const ADMIN_ENV = {
  ADMIN_EMAIL: 'Ops@PaySplit.test',
  ADMIN_PASSWORD: PASSWORD,
  ADMIN_FIRST_NAME: 'Tolu',
  ADMIN_LAST_NAME: 'Admin',
  ADMIN_PHONE_NUMBER: '08031112222',
};
const ADMIN = newUser({ email: 'ops@paysplit.test', firstName: 'Tolu', lastName: 'Admin' });

function as(accessToken: string) {
  const auth = { Authorization: `Bearer ${accessToken}` };
  return {
    get: (path: string) => request(ctx.app).get(path).set(auth),
    post: (path: string, body: object = {}) => request(ctx.app).post(path).set(auth).send(body),
    put: (path: string, body: object = {}) => request(ctx.app).put(path).set(auth).send(body),
  };
}

type Client = ReturnType<typeof as>;

async function signInAdmin(): Promise<Client> {
  await seedAdmin(ctx.db, ADMIN_ENV);
  return as((await login(ctx, ADMIN)).accessToken);
}

/** A KYC-approved customer with an active salary account. */
async function readyCustomer(user = newUser()): Promise<{ client: Client; id: string }> {
  const client = as(await signUpWithSalaryAccount(ctx, user));
  const me = await client.get('/v1/me').expect(200);
  return { client, id: me.body.id as string };
}

function startPayIn(admin: Client, userId: string, amountMinor = '25000000') {
  return admin.post('/v1/admin/pay-ins', { userId, amountMinor, idempotencyKey: randomUUID() });
}

/** The provider's pay-in webhook for a test pay-in, delivered and processed. */
async function confirmTestPayIn(reference: string, amount = 25_000_000) {
  await deliverWebhook(
    ctx.app,
    webhookBody('payment-succeeded-test-pay-in', { id: `payment-${reference}`, reference, amount }),
  ).expect(200);
  await ctx.runPaymentJobs();
}

describe('admin seeding and access', () => {
  it('creates the admin once and refuses an email a customer uses', async () => {
    await expect(seedAdmin(ctx.db, ADMIN_ENV)).resolves.toBe('created');
    await expect(seedAdmin(ctx.db, ADMIN_ENV)).resolves.toBe('already_admin');
    const admins = await ctx.db.select().from(users).where(eq(users.role, 'admin'));
    expect(admins).toHaveLength(1);
    expect(admins[0]).toMatchObject({ email: 'ops@paysplit.test', phoneNumber: '+2348031112222' });

    await registerAndVerify(ctx, newUser({ email: 'ada@example.com' }));
    await expect(
      seedAdmin(ctx.db, { ...ADMIN_ENV, ADMIN_EMAIL: 'ada@example.com' }),
    ).rejects.toThrow('customer');
  });

  it('records admin logins with their role', async () => {
    await signInAdmin();
    const [event] = await ctx.db
      .select()
      .from(auditEvents)
      .where(eq(auditEvents.action, 'auth.login_succeeded'));
    expect(event?.metadata).toEqual({ role: 'admin' });
  });

  it('keeps customers and anonymous callers out', async () => {
    const { client } = await readyCustomer();
    const forbidden = await client.get('/v1/admin/overview').expect(403);
    expect(forbidden.body.error.code).toBe('FORBIDDEN');
    await client.post('/v1/admin/pay-ins', {}).expect(403);
    await request(ctx.app).get('/v1/admin/users').expect(401);
  });
});

describe('admin overview and users', () => {
  it('counts customers and confirmed salary, keeping test pay-ins apart', async () => {
    const admin = await signInAdmin();
    await readyCustomer();
    await registerAndVerify(ctx, newUser({ email: 'bola@example.com', firstName: 'Bola' }));
    await deliverWebhook(ctx.app, await salaryPaymentBody(ctx.db)).expect(200);
    await ctx.runPaymentJobs();

    const overview = await admin.get('/v1/admin/overview').expect(200);
    expect(overview.body).toEqual({
      users: { total: 2, verified: 1, unverified: 1 },
      confirmedSalary: [{ amountMinor: '50000000', currency: 'NGN' }],
      confirmedTestPayIns: [],
    });
  });

  it('lists customers with eligibility and searches names literally', async () => {
    const admin = await signInAdmin();
    await readyCustomer();
    await registerAndVerify(ctx, newUser({ email: 'bola@example.com', firstName: 'Bola' }));

    const list = await admin.get('/v1/admin/users').expect(200);
    expect(list.body.total).toBe(2);
    expect(list.body.users).toEqual([
      expect.objectContaining({
        email: 'bola@example.com',
        kycStatus: 'not_started',
        salaryAccountStatus: 'not_requested',
        payInEligibility: { eligible: false, reason: 'kyc_not_approved' },
      }),
      expect.objectContaining({
        email: 'ada@example.com',
        kycStatus: 'approved',
        salaryAccountStatus: 'active',
        payInEligibility: { eligible: true, reason: null },
      }),
    ]);
    const found = await admin.get('/v1/admin/users').query({ search: 'BOLA' }).expect(200);
    const foundUsers = found.body.users as { email: string }[];
    expect(foundUsers.map((user) => user.email)).toEqual(['bola@example.com']);
    const wildcard = await admin.get('/v1/admin/users').query({ search: '%' }).expect(200);
    expect(wildcard.body.total).toBe(0);
  });

  it('shows one customer with masked account numbers and audits the view', async () => {
    const admin = await signInAdmin();
    const { client, id } = await readyCustomer();
    await client
      .post('/v1/beneficiaries', {
        name: 'Mama',
        category: 'family',
        bankCode: '058',
        accountNumber: '0123456789',
      })
      .expect(201);

    const detail = await admin.get(`/v1/admin/users/${id}`).expect(200);
    expect(detail.body.salaryAccount).toMatchObject({
      status: 'active',
      accountNumberLast4: '0737',
      balance: { amountMinor: '0', currency: 'NGN' },
    });
    expect(detail.body.beneficiaries).toEqual([
      expect.objectContaining({ name: 'Mama', accountNumberLast4: '6789' }),
    ]);
    expect(JSON.stringify(detail.body)).not.toContain('0123456789');
    expect(JSON.stringify(detail.body)).not.toContain('9930000737');
    expect(detail.body.kyc.identity.maskedNumber).not.toContain('54651333604');

    const views = await ctx.db
      .select()
      .from(auditEvents)
      .where(eq(auditEvents.action, 'admin.user_viewed'));
    expect(views).toEqual([expect.objectContaining({ subjectId: id })]);
    await admin.get(`/v1/admin/users/${randomUUID()}`).expect(404);
  });
});

describe('admin test pay-ins', () => {
  it('pays in through the provider, confirms on the webhook and splits with the same rules', async () => {
    const admin = await signInAdmin();
    const { client, id } = await readyCustomer();
    const savings = (
      await client.post('/v1/wallets', { name: 'Savings', category: 'savings' }).expect(201)
    ).body as { id: string };
    const rule = (
      await client
        .post('/v1/split-rules', {
          name: 'Save 20%',
          destinationType: 'wallet',
          destinationId: savings.id,
          allocation: { method: 'percentage', basisPoints: 2000 },
          priority: 1,
        })
        .expect(201)
    ).body as { id: string };
    await client.post(`/v1/split-rules/${rule.id}/activate`).expect(200);
    // This month's automatic split has already run: a test pay-in is still split on its own.
    await deliverWebhook(ctx.app, await salaryPaymentBody(ctx.db)).expect(200);
    await ctx.runPaymentJobs();

    const idempotencyKey = randomUUID();
    const body = { userId: id, amountMinor: '25000000', idempotencyKey };
    const created = await admin.post('/v1/admin/pay-ins', body).expect(201);
    expect(created.body).toMatchObject({
      status: 'queued',
      submitted: { amountMinor: '25000000', currency: 'NGN' },
      confirmed: null,
      user: { id, email: 'ada@example.com' },
      admin: { firstName: 'Tolu' },
      split: null,
    });
    const payInId = created.body.id as string;
    const again = await admin.post('/v1/admin/pay-ins', body).expect(200);
    expect(again.body.id).toBe(payInId);

    await ctx.runPaymentJobs();
    expect(ctx.payments.testPayInRequests).toEqual([
      {
        reference: payInId,
        amountMinor: 25_000_000n,
        currency: 'NGN',
        payer: { email: 'ada@example.com', name: 'Ada Okafor' },
        returnUrl: `http://localhost:3000/admin/pay-ins/${payInId}`,
      },
    ]);
    // The admin pays the sandbox checkout; only the webhook confirms the money arrived.
    expect((await admin.get(`/v1/admin/pay-ins/${payInId}`).expect(200)).body).toMatchObject({
      status: 'pending',
      checkoutUrl: checkoutUrl(payInId),
    });

    await confirmTestPayIn(payInId);
    await confirmTestPayIn(payInId);

    const payIn = await admin.get(`/v1/admin/pay-ins/${payInId}`).expect(200);
    expect(payIn.body).toMatchObject({
      status: 'confirmed',
      checkoutUrl: null,
      confirmed: { amountMinor: '25000000', currency: 'NGN' },
      split: {
        trigger: 'admin_test',
        status: 'successful',
        salary: { amountMinor: '25000000' },
        totals: { toWallets: { amountMinor: '5000000' }, remaining: { amountMinor: '20000000' } },
        allocations: [
          expect.objectContaining({
            ruleName: 'Save 20%',
            requested: { amountMinor: '5000000', currency: 'NGN' },
            allocated: { amountMinor: '5000000', currency: 'NGN' },
            status: 'successful',
          }),
        ],
      },
    });
    const receipts = await ctx.db
      .select()
      .from(salaryReceipts)
      .where(eq(salaryReceipts.origin, 'admin_test'));
    expect(receipts).toHaveLength(1);
    expect(await ctx.db.select().from(splitExecutions)).toHaveLength(2);

    const overview = await admin.get('/v1/admin/overview').expect(200);
    expect(overview.body).toMatchObject({
      confirmedSalary: [{ amountMinor: '50000000' }],
      confirmedTestPayIns: [{ amountMinor: '25000000' }],
    });
    // The customer sees it marked as a test pay-in, not salary.
    const account = await client.get('/v1/salary-account').expect(200);
    expect(account.body.recentReceipts[0]).toMatchObject({ origin: 'admin_test' });

    const history = await admin.get('/v1/admin/pay-ins').expect(200);
    expect(history.body).toMatchObject({
      total: 1,
      payIns: [{ id: payInId, status: 'confirmed', split: { trigger: 'admin_test' } }],
    });
    const actions = (await ctx.db.select().from(auditEvents)).map((event) => event.action);
    expect(actions).toEqual(
      expect.arrayContaining(['admin.pay_in_started', 'admin.pay_in_confirmed', 'salary.received']),
    );
  });

  it('only pays in to a KYC-approved customer with an active salary account', async () => {
    const admin = await signInAdmin();
    await registerAndVerify(ctx, newUser({ email: 'bola@example.com' }));
    const bola = (await login(ctx, newUser({ email: 'bola@example.com' }))).accessToken;
    const { body } = await as(bola).get('/v1/me').expect(200);

    const refused = await startPayIn(admin, body.id as string).expect(409);
    expect(refused.body.error.code).toBe('PAY_IN_NOT_ALLOWED');
    const [adminRow] = await ctx.db.select().from(users).where(eq(users.role, 'admin'));
    await startPayIn(admin, adminRow?.id ?? '').expect(404);
    expect(await ctx.db.select().from(adminPayIns)).toHaveLength(0);
  });

  it('never charges twice when the provider answer is lost', async () => {
    const admin = await signInAdmin();
    const { id } = await readyCustomer();
    const payInId = (await startPayIn(admin, id).expect(201)).body.id as string;

    ctx.payments.testPayInScript = 'unavailable_after_create';
    await ctx.runPaymentJobs();
    const [lost] = await ctx.db.select().from(adminPayIns);
    expect(lost).toMatchObject({ status: 'queued', submittedAt: expect.any(Date) });

    // The outbox retries the job: it asks the provider first and finds the charge.
    await ctx.services.adminPayInsService.start(payInId);
    expect(ctx.payments.testPayInRequests).toHaveLength(1);
    const [row] = await ctx.db.select().from(adminPayIns);
    expect(row).toMatchObject({ id: payInId, status: 'pending' });
  });

  it('refuses a reused key for another amount', async () => {
    const admin = await signInAdmin();
    const { id } = await readyCustomer();
    const idempotencyKey = randomUUID();
    await admin
      .post('/v1/admin/pay-ins', { userId: id, amountMinor: '100000', idempotencyKey })
      .expect(201);
    const reused = await admin
      .post('/v1/admin/pay-ins', { userId: id, amountMinor: '5000000', idempotencyKey })
      .expect(409);
    expect(reused.body.error.code).toBe('CONFLICT');
  });

  it('fails a queued pay-in when the user is no longer eligible or keys are live', async () => {
    const admin = await signInAdmin();
    const { id } = await readyCustomer();
    const first = (await startPayIn(admin, id).expect(201)).body.id as string;
    await ctx.db
      .update(salaryAccounts)
      .set({ status: 'failed' })
      .where(eq(salaryAccounts.userId, id));
    await ctx.runPaymentJobs();
    await ctx.db
      .update(salaryAccounts)
      .set({ status: 'active' })
      .where(eq(salaryAccounts.userId, id));
    const second = (await startPayIn(admin, id).expect(201)).body.id as string;
    ctx.payments.testMode = false;
    await ctx.runPaymentJobs();

    expect(ctx.payments.testPayInRequests).toHaveLength(0);
    const rows = await ctx.db.select().from(adminPayIns);
    expect(rows.find((row) => row.id === first)).toMatchObject({ status: 'failed' });
    expect(rows.find((row) => row.id === second)).toMatchObject({
      status: 'failed',
      failureReason: 'The payment provider is not in test mode.',
    });
  });

  it('checks a pending pay-in with the provider and fails it when the charge fails later', async () => {
    const admin = await signInAdmin();
    const { id } = await readyCustomer();
    ctx.payments.testPayInScript = 'pending';
    const payInId = (await startPayIn(admin, id).expect(201)).body.id as string;
    await ctx.runPaymentJobs();
    const checks = await ctx.db
      .select()
      .from(outboxMessages)
      .where(eq(outboxMessages.topic, 'admin_pay_in.verify'));
    expect(checks).toEqual([expect.objectContaining({ payload: { payInId, check: 1 } })]);

    const held = ctx.payments.testPayIns.get(payInId);
    if (!held) throw new Error('No test pay-in');
    Object.assign(held, { state: 'failed', failureReason: 'Declined' });
    await ctx.services.adminPayInsService.verify(payInId, 1);
    const [row] = await ctx.db.select().from(adminPayIns);
    expect(row).toMatchObject({ status: 'failed', failureReason: 'Declined' });
  });

  it('confirms a paid pay-in on a check, without waiting for its webhook', async () => {
    const admin = await signInAdmin();
    const { id } = await readyCustomer();
    ctx.payments.testPayInScript = 'pending';
    const payInId = (await startPayIn(admin, id).expect(201)).body.id as string;
    await ctx.runPaymentJobs();

    ctx.payments.payTestPayIn(payInId);
    await ctx.services.adminPayInsService.verify(payInId, 1);
    await ctx.services.adminPayInsService.verify(payInId, 2);

    const [row] = await ctx.db.select().from(adminPayIns);
    expect(row).toMatchObject({ status: 'confirmed' });
    const receipts = await ctx.db
      .select()
      .from(salaryReceipts)
      .where(eq(salaryReceipts.origin, 'admin_test'));
    expect(receipts).toHaveLength(1);
  });

  it('marks a pay-in the provider refuses as failed, with the reason', async () => {
    const admin = await signInAdmin();
    const { id } = await readyCustomer();
    ctx.payments.testPayInScript = 'rejected';
    const payInId = (await startPayIn(admin, id).expect(201)).body.id as string;
    await ctx.runPaymentJobs();

    const payIn = await admin.get(`/v1/admin/pay-ins/${payInId}`).expect(200);
    expect(payIn.body).toMatchObject({ status: 'failed', failureReason: 'Invalid amount' });
  });

  it('ignores a test pay-in webhook PaySplit did not start', async () => {
    await readyCustomer();
    await confirmTestPayIn(randomUUID());
    await deliverWebhook(
      ctx.app,
      webhookBody('payment-succeeded-test-pay-in', { id: 'payment-1', reference: 'not-a-uuid' }),
    ).expect(200);
    await ctx.runPaymentJobs();
    const events = await ctx.db.select().from(providerEvents);
    expect(events.map((event) => event.outcome)).toEqual([
      'no admin pay-in for reference',
      'no admin pay-in for reference',
    ]);
    expect(await ctx.db.select().from(salaryReceipts)).toHaveLength(0);
  });

  it('refuses test pay-ins without test keys', async () => {
    const admin = await signInAdmin();
    const { id } = await readyCustomer();
    ctx.payments.testMode = false;
    const refused = await startPayIn(admin, id).expect(409);
    expect(refused.body.error.code).toBe('TEST_PAY_INS_UNAVAILABLE');
  });
});

describe('admin salary payments, audit log and settings', () => {
  it('lists and filters salary payments and opens one', async () => {
    const admin = await signInAdmin();
    const { id } = await readyCustomer();
    await deliverWebhook(ctx.app, await salaryPaymentBody(ctx.db)).expect(200);
    const payInId = (await startPayIn(admin, id).expect(201)).body.id as string;
    await ctx.runPaymentJobs();
    await confirmTestPayIn(payInId);

    const all = await admin.get('/v1/admin/salary-receipts').expect(200);
    expect(all.body.total).toBe(2);
    const tests = await admin
      .get('/v1/admin/salary-receipts')
      .query({ origin: 'admin_test' })
      .expect(200);
    expect(tests.body.receipts).toEqual([
      expect.objectContaining({ providerReference: payInId, origin: 'admin_test' }),
    ]);
    const byReference = await admin
      .get('/v1/admin/salary-receipts')
      .query({ search: '01a26b01-7c3e' })
      .expect(200);
    expect(byReference.body.receipts).toEqual([
      expect.objectContaining({
        origin: 'collection_account',
        user: expect.objectContaining({ id }),
      }),
    ]);
    const future = await admin
      .get('/v1/admin/salary-receipts')
      .query({ from: '2099-01-01T00:00:00Z' })
      .expect(200);
    expect(future.body.total).toBe(0);
    await admin.get('/v1/admin/salary-receipts').query({ unknown: 'x' }).expect(400);

    const receiptId = tests.body.receipts[0].id as string;
    const detail = await admin.get(`/v1/admin/salary-receipts/${receiptId}`).expect(200);
    expect(detail.body).toMatchObject({ adminPayInId: payInId, splitStatus: 'split' });
  });

  it('shows the audit log, filtered by action prefix', async () => {
    const admin = await signInAdmin();
    await readyCustomer();
    const auth = await admin.get('/v1/admin/audit-events').query({ action: 'auth' }).expect(200);
    const authEvents = auth.body.events as { action: string }[];
    expect(authEvents.length).toBeGreaterThan(0);
    expect(authEvents.every((event) => event.action.startsWith('auth.'))).toBe(true);
    const kyc = await admin
      .get('/v1/admin/audit-events')
      .query({ action: 'kyc.approved' })
      .expect(200);
    expect(kyc.body.events).toEqual([
      expect.objectContaining({ action: 'kyc.approved', subjectType: expect.any(String) }),
    ]);
    await admin.get('/v1/admin/audit-events').query({ action: "'; drop" }).expect(400);
  });

  it('updates the admin profile and records it', async () => {
    const admin = await signInAdmin();
    const updated = await admin
      .put('/v1/admin/profile', {
        firstName: 'Tolulope',
        lastName: 'Admin',
        phoneNumber: '08035556666',
      })
      .expect(200);
    expect(updated.body).toMatchObject({ firstName: 'Tolulope', phoneNumber: '+2348035556666' });
    const invalid = await admin
      .put('/v1/admin/profile', { firstName: 'T', lastName: 'A', phoneNumber: '12' })
      .expect(400);
    expect(invalid.body.error.fields.phoneNumber).toBeDefined();
    const [event] = await ctx.db
      .select()
      .from(auditEvents)
      .where(eq(auditEvents.action, 'admin.profile_updated'));
    expect(event?.metadata).toEqual({ changed: ['firstName', 'phoneNumber'] });
  });
});
