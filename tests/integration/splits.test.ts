import { randomUUID } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import {
  auditEvents,
  ledgerEntries,
  ledgerTransactions,
  outboxMessages,
  salaryReceipts,
  splitExecutions,
  transfers,
} from '../../src/db/schema/index.js';
import { enqueueAutomaticSplit } from '../../src/modules/splits/splits.service.js';
import { deliverWebhook, webhookBody } from '../support/paystack-webhooks.js';
import { newUser, signUpWithApprovedKyc, useTestApp } from '../support/test-app.js';

const ctx = useTestApp();

const SALARY = 50_000_000n; // ₦500,000 in the pay-in fixture.

function as(accessToken: string) {
  const auth = { Authorization: `Bearer ${accessToken}` };
  const post = (path: string, body: object = {}) =>
    request(ctx.app).post(path).set(auth).send(body);
  return {
    async wallet(name = 'Savings') {
      return (await post('/v1/wallets', { name, category: 'savings' }).expect(201)).body as {
        id: string;
      };
    },
    async beneficiary() {
      return (
        await post('/v1/beneficiaries', {
          name: 'Mama',
          category: 'family',
          bankCode: '058',
          accountNumber: '0123456789',
          narration: 'Monthly upkeep',
        }).expect(201)
      ).body as { id: string };
    },
    /** Creates and activates a rule. */
    async rule(destination: { type: string; id: string }, allocation: object, priority = 1) {
      const rule = (
        await post('/v1/split-rules', {
          name: `Rule ${String(priority)}`,
          destinationType: destination.type,
          destinationId: destination.id,
          allocation,
          priority,
        }).expect(201)
      ).body as { id: string };
      await post(`/v1/split-rules/${rule.id}/activate`).expect(200);
      return rule;
    },
    salary: async () =>
      (await request(ctx.app).get('/v1/salary-account').set(auth).expect(200)).body.balance
        .amountMinor as string,
    walletBalance: async (id: string) =>
      (await request(ctx.app).get(`/v1/wallets/${id}`).set(auth).expect(200)).body.balance
        .amountMinor as string,
    list: () => request(ctx.app).get('/v1/splits').set(auth),
    get: (id: string) => request(ctx.app).get(`/v1/splits/${id}`).set(auth),
    preview: () => request(ctx.app).get('/v1/splits/preview').set(auth),
    run: (idempotencyKey: string = randomUUID()) => post('/v1/splits/run', { idempotencyKey }),
    notifications: (activityEmails: boolean) =>
      request(ctx.app).put('/v1/me/notifications').set(auth).send({ activityEmails }),
  };
}

type Client = ReturnType<typeof as>;

async function readyUser(user = newUser()): Promise<Client> {
  const client = as(await signUpWithApprovedKyc(ctx, user));
  await ctx.runPaymentJobs();
  return client;
}

/** A confirmed salary payment, delivered and processed (which runs the automatic split). */
async function payIn(data: Record<string, unknown> = {}) {
  await deliverWebhook(ctx.app, webhookBody('charge-success-dedicated-nuban', data)).expect(200);
  await ctx.runPaymentJobs();
}

async function onlyTransfer() {
  const rows = await ctx.db.select().from(transfers);
  expect(rows).toHaveLength(1);
  const [transfer] = rows;
  if (!transfer) throw new Error('No transfer');
  return transfer;
}

/** A transfer webhook for one of our transfers, delivered and processed. */
async function transferWebhook(name: string, reference: string, id = 860703114) {
  await deliverWebhook(ctx.app, webhookBody(name, { reference, id })).expect(200);
  await ctx.runPaymentJobs();
}

async function ledgerTotal(): Promise<string | undefined> {
  const [row] = await ctx.db
    .select({ sum: sql<string>`coalesce(sum(${ledgerEntries.amountMinor}), 0)` })
    .from(ledgerEntries);
  return row?.sum;
}

function requireTransfersService() {
  const service = ctx.services.transfersService;
  if (!service) throw new Error('No transfers service');
  return service;
}

const wallet = (id: string) => ({ type: 'wallet', id });
const beneficiary = (id: string) => ({ type: 'beneficiary', id });
const fixed = (amountMinor: string) => ({ method: 'fixed', amountMinor });
const percent = (basisPoints: number) => ({ method: 'percentage', basisPoints });

describe('automatic split', () => {
  it('splits a confirmed pay-in by priority and pays the beneficiary through the provider', async () => {
    const client = await readyUser();
    const savings = await client.wallet();
    const mama = await client.beneficiary();
    await client.rule(wallet(savings.id), percent(2000), 2);
    await client.rule(beneficiary(mama.id), fixed('5000000'), 1);

    await payIn();

    // The wallet gets its 20% at once; the transfer is reserved and sent.
    expect(await client.walletBalance(savings.id)).toBe('10000000');
    expect(await client.salary()).toBe('35000000');
    const transfer = await onlyTransfer();
    expect(transfer).toMatchObject({ status: 'pending', amountMinor: 5_000_000n });
    expect(ctx.payments.transferRequests).toEqual([
      {
        reference: transfer.id,
        amountMinor: 5_000_000n,
        currency: 'NGN',
        recipient: { name: 'MAMA ADA OKAFOR', bankCode: '058', accountNumber: '0123456789' },
        reason: 'Monthly upkeep',
      },
    ]);

    const [summary] = (await client.list().expect(200)).body.executions;
    expect(summary).toMatchObject({
      trigger: 'automatic',
      status: 'pending',
      salary: { amountMinor: SALARY.toString() },
      totals: {
        toWallets: { amountMinor: '10000000' },
        toBeneficiaries: { amountMinor: '0' },
        pending: { amountMinor: '5000000' },
        remaining: { amountMinor: '35000000' },
      },
    });

    await transferWebhook('transfer-success', transfer.id);

    const detail = (await client.get(summary.id).expect(200)).body;
    expect(detail.status).toBe('successful');
    expect(detail.completedAt).not.toBeNull();
    expect(detail.totals.toBeneficiaries.amountMinor).toBe('5000000');
    expect(detail.allocations).toMatchObject([
      { ruleName: 'Rule 1', status: 'successful' },
      { ruleName: 'Rule 2', status: 'successful' },
    ]);
    expect(detail.allocations[0].transfer).toMatchObject({
      status: 'successful',
      reference: transfer.id,
      accountNumberLast4: '6789',
      fee: { amountMinor: '2500' },
    });
    expect(await ledgerTotal()).toBe('0');
    const actions = (await ctx.db.select().from(auditEvents)).map((row) => row.action);
    expect(actions).toEqual(expect.arrayContaining(['split.executed', 'transfer.succeeded']));
  });

  it('splits each pay cycle once, however often the pay-in or its job arrive', async () => {
    const client = await readyUser();
    const savings = await client.wallet();
    await client.rule(wallet(savings.id), percent(1000));

    await payIn();
    await payIn();
    // A second salary in the same month stays in the salary account for Run Now.
    await payIn({ id: 1504248188, reference: '1640115247' });

    expect(await ctx.db.select().from(splitExecutions)).toHaveLength(1);
    expect(await client.walletBalance(savings.id)).toBe('5000000');
    expect(await client.salary()).toBe((2n * SALARY - 5_000_000n).toString());
  });

  it('skips rules it cannot pay in full and keeps going (FR-19)', async () => {
    const client = await readyUser();
    const rent = await client.wallet('Rent');
    const car = await client.wallet('Car');
    const fun = await client.wallet('Fun');
    await client.rule(wallet(rent.id), percent(6000), 1);
    await client.rule(wallet(car.id), fixed('30000000'), 2);
    await client.rule(wallet(fun.id), percent(1000), 3);

    await payIn();

    const [summary] = (await client.list().expect(200)).body.executions;
    const detail = (await client.get(summary.id).expect(200)).body;
    expect(detail.status).toBe('partially_completed');
    expect(detail.allocations[1]).toMatchObject({
      status: 'skipped',
      skipReason: 'insufficient_funds',
      requested: { amountMinor: '30000000' },
      availableAtTurn: { amountMinor: '20000000' },
      allocated: { amountMinor: '0' },
    });
    expect(await client.walletBalance(fun.id)).toBe('5000000');
    expect(await client.salary()).toBe('15000000');
  });

  it('does nothing without active rules', async () => {
    const client = await readyUser();
    await payIn();
    expect(await ctx.db.select().from(splitExecutions)).toHaveLength(0);
    expect(await client.salary()).toBe(SALARY.toString());
  });
});

describe('transfers', () => {
  async function withPendingTransfer() {
    const client = await readyUser();
    const mama = await client.beneficiary();
    await client.rule(beneficiary(mama.id), fixed('5000000'));
    await payIn();
    return { client, transfer: await onlyTransfer() };
  }

  it('returns the money to the salary account when the transfer fails', async () => {
    const { client, transfer } = await withPendingTransfer();
    expect(await client.salary()).toBe('45000000');

    await transferWebhook('transfer-failed', transfer.id);

    expect(await client.salary()).toBe(SALARY.toString());
    const [summary] = (await client.list().expect(200)).body.executions;
    expect(summary.status).toBe('failed');
    const detail = (await client.get(summary.id).expect(200)).body;
    expect(detail.allocations[0]).toMatchObject({
      status: 'failed',
      allocated: { amountMinor: '0' },
      transfer: { status: 'failed', failureReason: 'Account is dormant' },
    });
    expect(await ledgerTotal()).toBe('0');
    const subjects = (await ctx.db.select().from(outboxMessages)).map((m) => m.payload?.subject);
    expect(subjects).toContain('A transfer did not go through');
  });

  it('skips the transfer-sent email but still alerts a reversal when activity emails are off', async () => {
    const subjects = async () =>
      (await ctx.db.select().from(outboxMessages)).map((m) => m.payload?.subject);
    const sent = await withPendingTransfer();
    await sent.client.notifications(false).expect(200);
    await transferWebhook('transfer-success', sent.transfer.id);
    expect(await subjects()).not.toContain('Transfer sent');

    await transferWebhook('transfer-reversed', sent.transfer.id, 860703116);
    expect(await subjects()).toContain('A transfer did not go through');
  });

  it('never moves a finished transfer back, and handles a later reversal', async () => {
    const { client, transfer } = await withPendingTransfer();
    await transferWebhook('transfer-success', transfer.id);
    await transferWebhook('transfer-failed', transfer.id, 860703115);
    expect((await onlyTransfer()).status).toBe('successful');
    expect(await client.salary()).toBe('45000000');

    await transferWebhook('transfer-reversed', transfer.id, 860703116);
    expect((await onlyTransfer()).status).toBe('reversed');
    expect(await client.salary()).toBe(SALARY.toString());
    expect(await ledgerTotal()).toBe('0');
  });

  it('books a fee the provider reports after an immediate success', async () => {
    ctx.payments.transferScript = 'successful';
    const client = await readyUser();
    const mama = await client.beneficiary();
    await client.rule(beneficiary(mama.id), fixed('5000000'));
    await payIn();
    const transfer = await onlyTransfer();
    expect(transfer).toMatchObject({ status: 'successful', feeMinor: 1000n });

    // The provider answered with a fee already: a webhook repeating it books nothing more.
    await transferWebhook('transfer-success', transfer.id);
    expect((await onlyTransfer()).feeMinor).toBe(1000n);

    await ctx.db.update(transfers).set({ feeMinor: null });
    await transferWebhook('transfer-success', transfer.id, 860703117);
    expect((await onlyTransfer()).feeMinor).toBe(2500n);
    expect(await ledgerTotal()).toBe('0');
    expect(await client.salary()).toBe('45000000');
  });

  it('verifies after a timeout instead of sending the transfer twice', async () => {
    ctx.payments.transferScript = 'unavailable_after_create';
    const client = await readyUser();
    const mama = await client.beneficiary();
    await client.rule(beneficiary(mama.id), fixed('5000000'));
    await payIn();

    const [job] = await ctx.db
      .select()
      .from(outboxMessages)
      .where(eq(outboxMessages.topic, 'transfer.initiate'));
    expect(job).toMatchObject({ status: 'pending', attempts: 1 });
    expect((await onlyTransfer()).status).toBe('queued');

    // The retry finds the transfer the provider already made.
    await ctx.db
      .update(outboxMessages)
      .set({ availableAt: new Date() })
      .where(eq(outboxMessages.topic, 'transfer.initiate'));
    await ctx.runPaymentJobs();

    expect(ctx.payments.transferRequests).toHaveLength(1);
    expect((await onlyTransfer()).status).toBe('pending');
  });

  it('marks a refused transfer failed and gives the money back', async () => {
    ctx.payments.transferScript = 'rejected';
    const client = await readyUser();
    const mama = await client.beneficiary();
    await client.rule(beneficiary(mama.id), fixed('5000000'));
    await payIn();

    expect(await onlyTransfer()).toMatchObject({
      status: 'failed',
      failureReason: 'Insufficient balance',
    });
    expect(await client.salary()).toBe(SALARY.toString());
  });

  it('reconciles a pending transfer with the provider when no webhook comes', async () => {
    const { client, transfer } = await withPendingTransfer();
    const verify = ctx.services.transfersService;
    if (!verify) throw new Error('No transfers service');

    await verify.verify(transfer.id, 1);
    expect((await onlyTransfer()).status).toBe('pending');
    const checks = await ctx.db
      .select()
      .from(outboxMessages)
      .where(eq(outboxMessages.topic, 'transfer.verify'));
    // One from the first send, one from this check.
    expect(checks.map((check) => check.payload?.check)).toEqual([1, 2]);

    ctx.payments.settleTransfer(transfer.id, 'successful');
    await verify.verify(transfer.id, 2);
    expect((await onlyTransfer()).status).toBe('successful');
    const [summary] = (await client.list().expect(200)).body.executions;
    expect(summary.status).toBe('successful');
  });
  it('sends a transfer again when its first check finds the provider never got it', async () => {
    ctx.payments.transferScript = 'unavailable';
    const client = await readyUser();
    const mama = await client.beneficiary();
    await client.rule(beneficiary(mama.id), fixed('5000000'));
    await payIn();
    const transfer = await onlyTransfer();
    expect(transfer.status).toBe('queued');

    // Sending keeps failing until the outbox gives up; the check scheduled at the first send
    // still finds the transfer and sends it again.
    ctx.payments.transferScript = 'pending';
    await ctx.db.delete(outboxMessages).where(eq(outboxMessages.topic, 'transfer.initiate'));
    await requireTransfersService().verify(transfer.id, 1);
    await ctx.runPaymentJobs();

    expect((await onlyTransfer()).status).toBe('pending');
    expect(ctx.payments.transfers.size).toBe(1);
    expect(await client.salary()).toBe('45000000');
  });

  it('books the fee seen while pending when the success arrives without one', async () => {
    const { transfer } = await withPendingTransfer();
    // As when the provider's first answer (pending) already carried the fee.
    await ctx.db.update(transfers).set({ feeMinor: 2000n });

    ctx.payments.settleTransfer(transfer.id, 'successful', null);
    await requireTransfersService().verify(transfer.id, 1);

    const settled = await ctx.db
      .select({ amountMinor: ledgerEntries.amountMinor })
      .from(ledgerEntries)
      .innerJoin(ledgerTransactions, eq(ledgerEntries.transactionId, ledgerTransactions.id))
      .where(eq(ledgerTransactions.reference, `transfer:${transfer.id}:settled`));
    expect(settled.map((line) => line.amountMinor)).toContain(2000n);
    expect(await ledgerTotal()).toBe('0');
  });
});

describe('Run Now', () => {
  it('previews, then splits the unallocated salary once per key', async () => {
    const client = await readyUser();
    await payIn();
    const savings = await client.wallet();
    await client.rule(wallet(savings.id), percent(5000));

    const preview = (await client.preview().expect(200)).body;
    expect(preview).toMatchObject({
      available: { amountMinor: SALARY.toString() },
      blockedReason: null,
      allocations: [{ outcome: 'allocate', requested: { amountMinor: '25000000' } }],
      remaining: { amountMinor: '25000000' },
    });

    const key = randomUUID();
    const first = await client.run(key).expect(201);
    expect(first.body).toMatchObject({ trigger: 'manual', status: 'successful' });
    const again = await client.run(key).expect(200);
    expect(again.body.id).toBe(first.body.id);
    expect(await client.walletBalance(savings.id)).toBe('25000000');

    // Percentages now apply to what is left, never to money already allocated.
    const second = await client.run().expect(201);
    expect(second.body.allocations[0].allocated.amountMinor).toBe('12500000');
    expect(await client.salary()).toBe('12500000');
    expect(await ledgerTotal()).toBe('0');
  });

  it('does not split a pay-in again when its automatic run comes after Run Now', async () => {
    const client = await readyUser();
    await payIn();
    const savings = await client.wallet();
    await client.rule(wallet(savings.id), percent(5000));
    await client.run().expect(201);

    // The pay-in's automatic job arriving late (or again) finds its money already split.
    const [receipt] = await ctx.db.select().from(salaryReceipts);
    if (!receipt) throw new Error('No receipt');
    await ctx.db.transaction((tx) => enqueueAutomaticSplit(tx, receipt.id));
    await ctx.runPaymentJobs();

    expect(await ctx.db.select().from(splitExecutions)).toHaveLength(1);
    expect(await client.walletBalance(savings.id)).toBe('25000000');
  });

  it('explains why it cannot run', async () => {
    const client = await readyUser();
    expect((await client.preview().expect(200)).body.blockedReason).toBe('no_active_rules');
    expect((await client.run().expect(409)).body.error.code).toBe('NOTHING_TO_SPLIT');

    await payIn();
    expect((await client.run().expect(409)).body.error.code).toBe('NO_ACTIVE_RULES');
  });

  it("never shows one user's splits to another", async () => {
    const ada = await readyUser();
    const savings = await ada.wallet();
    await ada.rule(wallet(savings.id), percent(1000));
    await payIn();
    const [split] = (await ada.list().expect(200)).body.executions;

    const bola = as(await signUpWithApprovedKyc(ctx, newUser({ email: 'bola@example.com' })));
    await bola.get(split.id).expect(404);
    expect((await bola.list().expect(200)).body.executions).toEqual([]);
  });
});
