import { readFileSync } from 'node:fs';
import { eq, sql } from 'drizzle-orm';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import {
  auditEvents,
  ledgerEntries,
  outboxMessages,
  providerEvents,
  salaryAccounts,
  salaryReceipts,
} from '../../src/db/schema/index.js';
import {
  activeAccount,
  CUSTOMER_CODE,
  paystackSignature,
} from '../support/fake-payment-provider.js';
import {
  login,
  newUser,
  registerAndVerify,
  signUpWithApprovedKyc,
  useTestApp,
} from '../support/test-app.js';

const ctx = useTestApp();

function as(accessToken: string) {
  const auth = { Authorization: `Bearer ${accessToken}` };
  return {
    get: () => request(ctx.app).get('/v1/salary-account').set(auth),
    request: () => request(ctx.app).post('/v1/salary-account').set(auth),
  };
}

/** A fixture webhook with its customer code pointed at the fake provider's customer. */
function webhookBody(name: string, data: Record<string, unknown> = {}): string {
  const fixture = JSON.parse(
    readFileSync(new URL(`../fixtures/paystack/${name}.json`, import.meta.url), 'utf8'),
  ) as { event: string; data: Record<string, unknown> & { customer: object } };
  return JSON.stringify({
    event: fixture.event,
    data: {
      ...fixture.data,
      customer: { ...fixture.data.customer, customer_code: CUSTOMER_CODE },
      ...data,
    },
  });
}

function deliver(body: string, signature = paystackSignature(body)) {
  return request(ctx.app)
    .post('/webhooks/paystack')
    .set('Content-Type', 'application/json')
    .set('x-paystack-signature', signature)
    .send(body);
}

async function withActiveAccount() {
  const client = as(await signUpWithApprovedKyc(ctx));
  await ctx.runPaymentJobs();
  return client;
}

const auditActions = async () =>
  (await ctx.db.select({ action: auditEvents.action }).from(auditEvents)).map((row) => row.action);

const emailSubjects = async () =>
  (await ctx.db.select().from(outboxMessages))
    .map((row) => row.payload?.subject)
    .filter((subject) => subject !== undefined);

describe('salary account', () => {
  it('is not requested before KYC, and cannot be requested then', async () => {
    const user = newUser();
    await registerAndVerify(ctx, user);
    const client = as((await login(ctx, user)).accessToken);

    expect((await client.get().expect(200)).body).toEqual({
      status: 'not_requested',
      account: null,
      balance: null,
      recentReceipts: [],
    });
    const blocked = await client.request().expect(403);
    expect(blocked.body.error.code).toBe('KYC_REQUIRED');
    expect(ctx.payments.opened).toHaveLength(0);
  });

  it('opens automatically once KYC is approved', async () => {
    const client = as(await signUpWithApprovedKyc(ctx));
    expect((await client.get()).body.status).toBe('pending');

    await ctx.runPaymentJobs();

    expect((await client.get().expect(200)).body).toEqual({
      status: 'active',
      account: {
        accountNumber: '9930000737',
        accountName: 'PAYSPLIT/ADA OKAFOR',
        bankName: 'Test Bank',
      },
      balance: { amountMinor: '0', currency: 'NGN' },
      recentReceipts: [],
    });
    expect(ctx.payments.opened).toEqual([
      {
        email: 'ada@example.com',
        firstName: 'Ada',
        lastName: 'Okafor',
        phoneNumber: '+2348031234567',
      },
    ]);
    expect(await auditActions()).toContain('salary_account.activated');
    expect(await emailSubjects()).toContain('Your PaySplit salary account is ready');
  });

  it('answers a repeated request with the active account, without calling the provider', async () => {
    const client = await withActiveAccount();
    const response = await client.request().expect(202);
    await ctx.runPaymentJobs();

    expect(response.body.status).toBe('active');
    expect(ctx.payments.opened).toHaveLength(1);
  });

  it('marks the account failed when the provider refuses, and can be asked again', async () => {
    ctx.payments.openResult = 'rejected';
    const client = as(await signUpWithApprovedKyc(ctx));
    await ctx.runPaymentJobs();
    expect((await client.get()).body.status).toBe('failed');
    expect(await auditActions()).toContain('salary_account.failed');

    ctx.payments.openResult = activeAccount();
    expect((await client.request().expect(202)).body.status).toBe('pending');
    await ctx.runPaymentJobs();
    expect((await client.get()).body.status).toBe('active');
  });

  it('stays pending and retries later when the provider is down', async () => {
    ctx.payments.openResult = 'unavailable';
    const client = as(await signUpWithApprovedKyc(ctx));
    await ctx.runPaymentJobs();

    expect((await client.get()).body.status).toBe('pending');
    const [job] = await ctx.db
      .select()
      .from(outboxMessages)
      .where(eq(outboxMessages.topic, 'salary_account.open'));
    expect(job).toMatchObject({ status: 'pending', attempts: 1 });
  });

  it('activates a pending account when the provider assigns it by webhook', async () => {
    ctx.payments.openResult = { status: 'pending', customerReference: CUSTOMER_CODE };
    const client = as(await signUpWithApprovedKyc(ctx));
    await ctx.runPaymentJobs();
    expect((await client.get()).body.status).toBe('pending');

    await deliver(webhookBody('dedicatedaccount-assign-success')).expect(200);
    await ctx.runPaymentJobs();

    expect((await client.get()).body).toMatchObject({
      status: 'active',
      account: { accountNumber: '9930000737' },
    });
  });
});

describe('Paystack webhook', () => {
  it('rejects a bad signature and stores nothing', async () => {
    const body = webhookBody('charge-success-dedicated-nuban');
    const response = await deliver(body, paystackSignature(`${body} `)).expect(401);

    expect(response.body.error.code).toBe('UNAUTHENTICATED');
    expect(await ctx.db.select().from(providerEvents)).toHaveLength(0);
  });

  it('credits a pay-in once, however often it is delivered', async () => {
    const client = await withActiveAccount();
    const body = webhookBody('charge-success-dedicated-nuban');

    await deliver(body).expect(200);
    await deliver(body).expect(200);
    await ctx.runPaymentJobs();
    await deliver(body).expect(200);
    await ctx.runPaymentJobs();

    const account = (await client.get()).body;
    expect(account.balance).toEqual({ amountMinor: '50000000', currency: 'NGN' });
    expect(account.recentReceipts).toEqual([
      {
        id: expect.any(String),
        amount: { amountMinor: '50000000', currency: 'NGN' },
        senderName: 'ACME PAYROLL LTD',
        senderBank: 'Demo Bank',
        narration: 'December salary',
        paidAt: '2026-12-11T12:15:46.000Z',
      },
    ]);
    const [event] = await ctx.db.select().from(providerEvents);
    expect(event).toMatchObject({
      eventKey: 'charge.success:1504248187',
      status: 'processed',
      deliveries: 3,
      payload: null,
      outcome: 'salary receipt recorded',
    });
    expect(await ctx.db.select().from(salaryReceipts)).toHaveLength(1);
    expect(await emailSubjects()).toContain('Salary received');
    expect(await auditActions()).toContain('salary.received');
  });

  it('books the provider fee so every ledger transaction balances', async () => {
    await withActiveAccount();
    await deliver(webhookBody('charge-success-dedicated-nuban')).expect(200);
    await ctx.runPaymentJobs();

    const rows = await ctx.db.select({ amount: ledgerEntries.amountMinor }).from(ledgerEntries);
    expect(rows.map((row) => row.amount).sort()).toEqual(
      [-50_000_000n, 30_000n, 49_970_000n].sort(),
    );
    const [total] = await ctx.db
      .select({ sum: sql<string>`sum(${ledgerEntries.amountMinor})` })
      .from(ledgerEntries);
    expect(total?.sum).toBe('0');
  });

  it('ignores charges that are not transfers into a salary account', async () => {
    await withActiveAccount();
    await deliver(webhookBody('charge-success-card')).expect(200);
    await ctx.runPaymentJobs();

    const [event] = await ctx.db.select().from(providerEvents);
    expect(event).toMatchObject({ status: 'ignored', outcome: 'charge channel card' });
    expect(await ctx.db.select().from(salaryReceipts)).toHaveLength(0);
  });

  it('records a pay-in for an unknown customer without crediting anyone', async () => {
    await withActiveAccount();
    const body = webhookBody('charge-success-dedicated-nuban', {
      customer: { customer_code: 'CUS_someone_else' },
    });
    await deliver(body).expect(200);
    await ctx.runPaymentJobs();

    const [event] = await ctx.db.select().from(providerEvents);
    expect(event).toMatchObject({ status: 'processed', outcome: 'no salary account for customer' });
    expect(await ctx.db.select().from(salaryReceipts)).toHaveLength(0);
  });

  it('never moves an active account back to failed', async () => {
    const client = await withActiveAccount();
    await deliver(webhookBody('dedicatedaccount-assign-failed')).expect(200);
    await ctx.runPaymentJobs();

    expect((await client.get()).body.status).toBe('active');
    const [account] = await ctx.db.select().from(salaryAccounts);
    expect(account?.failureReason).toBeNull();
  });
});
