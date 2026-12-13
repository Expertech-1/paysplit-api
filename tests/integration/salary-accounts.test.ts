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
import { activeAccount, hepaidSignature } from '../support/fake-payment-provider.js';
import { deliverWebhook, salaryPaymentBody, webhookBody } from '../support/hepaid-webhooks.js';
import {
  KYC_IDENTITY,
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
    request: (identity: object = KYC_IDENTITY) =>
      request(ctx.app).post('/v1/salary-account').set(auth).send(identity),
  };
}

const deliver = (body: string, signature?: string) => deliverWebhook(ctx.app, body, signature);

async function withActiveAccount() {
  const client = as(await signUpWithApprovedKyc(ctx));
  await client.request().expect(202);
  return client;
}

async function onlyAccount() {
  const [account] = await ctx.db.select().from(salaryAccounts);
  if (!account) throw new Error('No salary account');
  return account;
}

/** Long enough for every queued account check to fall due. */
const ALL_CHECKS_DUE_MS = 24 * 60 * 60 * 1000;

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

  it('waits for the user to ask once KYC is approved', async () => {
    const client = as(await signUpWithApprovedKyc(ctx));
    await ctx.runPaymentJobs(ALL_CHECKS_DUE_MS);

    expect((await client.get()).body.status).toBe('not_requested');
    expect(ctx.payments.opened).toHaveLength(0);
  });

  it('opens with the verified identity number, which is never stored', async () => {
    const client = as(await signUpWithApprovedKyc(ctx));

    const response = await client.request().expect(202);

    expect(response.body).toEqual({
      status: 'active',
      account: { accountNumber: '9930000737', accountName: 'Ada Okafor', bankName: 'Wema bank' },
      balance: { amountMinor: '0', currency: 'NGN' },
      recentReceipts: [],
    });
    const account = await onlyAccount();
    expect(account).toMatchObject({ provider: 'hepaid', status: 'active' });
    expect(ctx.payments.opened).toEqual([
      {
        reference: account.customerReference,
        userId: account.userId,
        email: 'ada@example.com',
        firstName: 'Ada',
        lastName: 'Okafor',
        identity: { type: 'bvn', number: KYC_IDENTITY.idNumber },
      },
    ]);
    expect(await auditActions()).toEqual(
      expect.arrayContaining(['salary_account.requested', 'salary_account.activated']),
    );
    expect(await emailSubjects()).toContain('Your PaySplit salary account is ready');
    const stored = await ctx.db.execute(
      sql`select count(*)::int as n from (
        select row_to_json(t)::text as row from salary_accounts t
        union all select row_to_json(t)::text from audit_events t
        union all select row_to_json(t)::text from outbox_messages t
      ) rows where row like ${`%${KYC_IDENTITY.idNumber}%`}`,
    );
    expect(stored.rows).toEqual([{ n: 0 }]);
  });

  it('refuses an identity number other than the verified one', async () => {
    const client = as(await signUpWithApprovedKyc(ctx));

    const otherNumber = await client
      .request({ idType: 'bvn', idNumber: '22222222222' })
      .expect(400);
    const otherType = await client.request({ idType: 'nin', idNumber: '54651333604' }).expect(400);
    await client.request({ idType: 'bvn' }).expect(400);

    expect(otherNumber.body.error.fields).toEqual({
      idNumber: 'This is not the number you verified your identity with.',
    });
    expect(otherType.body.error.fields).toEqual({
      idType: 'Use the BVN you verified your identity with.',
    });
    expect(ctx.payments.opened).toHaveLength(0);
    expect(await ctx.db.select().from(salaryAccounts)).toHaveLength(0);
  });

  it('answers a repeated request with the active account, without calling the provider', async () => {
    const client = await withActiveAccount();
    const response = await client.request().expect(202);
    await ctx.runPaymentJobs(ALL_CHECKS_DUE_MS);

    expect(response.body.status).toBe('active');
    expect(ctx.payments.opened).toHaveLength(1);
  });

  it('marks the account failed when the provider refuses, and opens it on a new request', async () => {
    ctx.payments.openResult = 'rejected';
    const client = as(await signUpWithApprovedKyc(ctx));
    expect((await client.request().expect(202)).body.status).toBe('failed');
    const failed = await onlyAccount();
    expect(failed.failureReason).toBe('Customer BVN could not be validated');
    expect(await auditActions()).toContain('salary_account.failed');

    ctx.payments.openResult = activeAccount();
    expect((await client.request().expect(202)).body.status).toBe('active');
    const [first, second] = ctx.payments.opened;
    expect(second?.reference).not.toBe(first?.reference);
    await ctx.runPaymentJobs(ALL_CHECKS_DUE_MS);
    expect((await client.get()).body.status).toBe('active');
  });

  it('opens a new account for a user whose active account is at an earlier provider', async () => {
    const client = await withActiveAccount();
    await ctx.db.update(salaryAccounts).set({ provider: 'paystack', accountNumber: '1111111111' });

    expect((await client.request().expect(202)).body).toMatchObject({
      status: 'active',
      account: { accountNumber: '9930000737', bankName: 'Wema bank' },
    });
    expect(await onlyAccount()).toMatchObject({ provider: 'hepaid' });
    expect(ctx.payments.opened).toHaveLength(2);
  });

  it.each(['pending', 'failed', 'active'] as const)(
    'asks again for an account left %s at an earlier provider',
    async (status) => {
      const client = await withActiveAccount();
      await ctx.db
        .update(salaryAccounts)
        .set({ provider: 'paystack', status, customerReference: 'CUS_old' });

      expect((await client.get().expect(200)).body).toMatchObject({
        status: 'not_requested',
        account: null,
        balance: { amountMinor: '0', currency: 'NGN' },
      });
      expect((await client.request().expect(202)).body.status).toBe('active');
      expect(await onlyAccount()).toMatchObject({ provider: 'hepaid', status: 'active' });
    },
  );

  it('stays pending when the provider does not answer, then fails if it never got the request', async () => {
    ctx.payments.openResult = 'unavailable';
    const client = as(await signUpWithApprovedKyc(ctx));
    expect((await client.request().expect(202)).body.status).toBe('pending');

    await ctx.runPaymentJobs(ALL_CHECKS_DUE_MS);

    expect((await client.get()).body.status).toBe('failed');
    expect((await onlyAccount()).failureReason).toBe('The provider has no record of the request.');
  });

  it('activates an account the provider was still reserving, on a later check', async () => {
    ctx.payments.openResult = { status: 'pending' };
    const client = as(await signUpWithApprovedKyc(ctx));
    expect((await client.request().expect(202)).body.status).toBe('pending');
    await ctx.runPaymentJobs();
    expect((await client.get()).body.status).toBe('pending');

    const { customerReference } = await onlyAccount();
    ctx.payments.collectionAccounts.set(String(customerReference), activeAccount());
    await ctx.runPaymentJobs(ALL_CHECKS_DUE_MS);

    expect((await client.get()).body).toMatchObject({
      status: 'active',
      account: { accountNumber: '9930000737' },
    });
    const checks = await ctx.db
      .select()
      .from(outboxMessages)
      .where(eq(outboxMessages.topic, 'salary_account.check'));
    expect(checks.every((check) => check.status === 'sent')).toBe(true);
  });

  it('fails an account still pending after every check, so the user can ask again', async () => {
    ctx.payments.openResult = { status: 'pending' };
    const client = as(await signUpWithApprovedKyc(ctx));
    await client.request().expect(202);

    await ctx.runPaymentJobs(ALL_CHECKS_DUE_MS);

    expect((await client.get()).body.status).toBe('failed');
    expect((await onlyAccount()).failureReason).toBe(
      'The provider did not open the account in time.',
    );
  });
});

describe('HePaid webhook', () => {
  it('rejects a bad signature and stores nothing', async () => {
    const body = webhookBody('virtual-account-credited');
    const tampered = await deliver(body, hepaidSignature(`${body} `)).expect(401);
    const stale = await deliver(
      body,
      hepaidSignature(body, new Date(Date.now() - 10 * 60 * 1000)),
    ).expect(401);

    expect(tampered.body.error.code).toBe('UNAUTHENTICATED');
    expect(stale.body.error.code).toBe('UNAUTHENTICATED');
    expect(await ctx.db.select().from(providerEvents)).toHaveLength(0);
  });

  it('credits a pay-in once, however often it is delivered', async () => {
    const client = await withActiveAccount();
    const body = await salaryPaymentBody(ctx.db);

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
        senderBank: '058',
        narration: 'December salary',
        paidAt: '2026-12-11T12:15:46.000Z',
        origin: 'collection_account',
      },
    ]);
    const [event] = await ctx.db.select().from(providerEvents);
    expect(event).toMatchObject({
      eventKey: 'evt_virtual_account.credited_01a26b01-7c3e-7b10-8000-0a1b2c3d4e05',
      status: 'processed',
      deliveries: 3,
      payload: null,
      outcome: 'salary receipt recorded',
    });
    expect(await ctx.db.select().from(salaryReceipts)).toHaveLength(1);
    expect(await emailSubjects()).toContain('Salary received');
    expect(await auditActions()).toContain('salary.received');
  });

  it('finds pay-ins by polling when webhooks are off, once each and oldest first', async () => {
    const client = await withActiveAccount();
    const { customerReference } = await onlyAccount();
    if (!customerReference) throw new Error('No reference');
    const payIn = {
      amountMinor: 50_000_000n,
      feeMinor: 30_000n,
      currency: 'NGN',
      senderName: 'ACME PAYROLL LTD',
      senderBank: '058',
      narration: 'December salary',
    };
    ctx.payments.credit(customerReference, {
      ...payIn,
      reference: 'trx_first',
      paidAt: new Date('2026-12-11T12:00:00Z'),
    });
    ctx.payments.credit(customerReference, {
      ...payIn,
      reference: 'trx_second',
      amountMinor: 10_000_000n,
      paidAt: new Date('2026-12-11T13:00:00Z'),
    });

    expect(await ctx.services.salaryAccountService.pollPayIns()).toBe(2);
    expect(await ctx.services.salaryAccountService.pollPayIns()).toBe(0);

    const receipts = await ctx.db
      .select({ reference: salaryReceipts.providerReference })
      .from(salaryReceipts)
      .orderBy(salaryReceipts.createdAt);
    expect(receipts.map((row) => row.reference)).toEqual(['trx_first', 'trx_second']);
    expect((await client.get()).body.balance).toEqual({ amountMinor: '60000000', currency: 'NGN' });
  });

  it('carries on when an account cannot be read, for the next poll to retry', async () => {
    await withActiveAccount();
    ctx.payments.creditsDown = true;
    expect(await ctx.services.salaryAccountService.pollPayIns()).toBe(0);
  });

  it('skips the salary email when the user turned activity emails off', async () => {
    const accessToken = await signUpWithApprovedKyc(ctx);
    await as(accessToken).request().expect(202);
    await request(ctx.app)
      .put('/v1/me/notifications')
      .set({ Authorization: `Bearer ${accessToken}` })
      .send({ activityEmails: false })
      .expect(200);

    await deliver(await salaryPaymentBody(ctx.db)).expect(200);
    await ctx.runPaymentJobs();

    expect(await ctx.db.select().from(salaryReceipts)).toHaveLength(1);
    expect(await emailSubjects()).not.toContain('Salary received');
  });

  it('books the provider fee so every ledger transaction balances', async () => {
    await withActiveAccount();
    await deliver(await salaryPaymentBody(ctx.db)).expect(200);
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

  it('ignores payments PaySplit did not start (the key is shared with other products)', async () => {
    await withActiveAccount();
    await deliver(webhookBody('payment-succeeded-other')).expect(200);
    await ctx.runPaymentJobs();

    const [event] = await ctx.db.select().from(providerEvents);
    expect(event).toMatchObject({
      status: 'ignored',
      outcome: 'payment not started by a PaySplit test pay-in',
    });
    expect(await ctx.db.select().from(salaryReceipts)).toHaveLength(0);
  });

  it('records a credit into an account that is not ours without crediting anyone', async () => {
    await withActiveAccount();
    await deliver(await salaryPaymentBody(ctx.db, {}, 'someone_elses_account')).expect(200);
    await ctx.runPaymentJobs();

    const [event] = await ctx.db.select().from(providerEvents);
    expect(event).toMatchObject({ status: 'processed', outcome: 'no salary account for customer' });
    expect(await ctx.db.select().from(salaryReceipts)).toHaveLength(0);
  });
});
