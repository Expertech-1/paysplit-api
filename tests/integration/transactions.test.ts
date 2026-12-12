import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { transfers } from '../../src/db/schema/index.js';
import { lagosDayOf } from '../../src/core/time/lagos.js';
import { deliverWebhook, webhookBody } from '../support/paystack-webhooks.js';
import {
  login,
  newUser,
  registerAndVerify,
  signUpWithApprovedKyc,
  useTestApp,
} from '../support/test-app.js';

const ctx = useTestApp();

const SALARY = '50000000'; // ₦500,000 in the pay-in fixture.
const today = () => lagosDayOf(new Date());

function as(accessToken: string) {
  const auth = { Authorization: `Bearer ${accessToken}` };
  const post = (path: string, body: object = {}) =>
    request(ctx.app).post(path).set(auth).send(body);
  const get = (path: string) => request(ctx.app).get(path).set(auth);
  return {
    get,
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
    },
    withdraw: (walletId: string, amountMinor: string) =>
      post(`/v1/wallets/${walletId}/withdrawals`, {
        amountMinor,
        idempotencyKey: randomUUID(),
      }).expect(200),
    async list(query: Record<string, string> = {}) {
      const res = await get('/v1/transactions').query(query).expect(200);
      return res.body as { transactions: Summary[]; total: number };
    },
    statement: (query: Record<string, string>) => get('/v1/statements').query(query),
    async moneyTotal() {
      const salary = (await get('/v1/salary-account').expect(200)).body.balance.amountMinor;
      const wallets = (await get('/v1/wallets').expect(200)).body.wallets as {
        balance: { amountMinor: string };
      }[];
      return wallets.reduce((total, w) => total + BigInt(w.balance.amountMinor), BigInt(salary));
    },
  };
}

interface Summary {
  id: string;
  type: string;
  status: string;
  direction: string;
  amount: { amountMinor: string };
  description: string;
  destination: { type: string; name: string; detail: string | null };
  receiptAvailable: boolean;
}

async function readyUser() {
  const client = as(await signUpWithApprovedKyc(ctx, newUser()));
  await ctx.runPaymentJobs();
  return client;
}

async function payIn() {
  await deliverWebhook(ctx.app, webhookBody('charge-success-dedicated-nuban')).expect(200);
  await ctx.runPaymentJobs();
}

async function transferWebhook(name: string, id = 860703114) {
  const [transfer] = await ctx.db.select().from(transfers);
  if (!transfer) throw new Error('No transfer');
  await deliverWebhook(ctx.app, webhookBody(name, { reference: transfer.id, id })).expect(200);
  await ctx.runPaymentJobs();
  return transfer;
}

/** A user whose pay-in was split: 20% to a wallet and ₦50,000 to a beneficiary (pending). */
async function splitUser() {
  const client = await readyUser();
  const savings = await client.wallet();
  const mama = await client.beneficiary();
  await client.rule(
    { type: 'wallet', id: savings.id },
    { method: 'percentage', basisPoints: 2000 },
    2,
  );
  await client.rule(
    { type: 'beneficiary', id: mama.id },
    { method: 'fixed', amountMinor: '5000000' },
    1,
  );
  await payIn();
  return { client, savings, mama };
}

const byType = (rows: Summary[], type: string) => rows.find((row) => row.type === type);

describe('transaction history', () => {
  it('lists every movement of the salary from the ledger, newest first', async () => {
    const { client, savings } = await splitUser();

    const { transactions, total } = await client.list();
    expect(total).toBe(3);
    expect(byType(transactions, 'salary_received')).toMatchObject({
      status: 'successful',
      direction: 'in',
      amount: { amountMinor: SALARY },
      description: 'Salary from ACME PAYROLL LTD',
      receiptAvailable: true,
    });
    expect(byType(transactions, 'wallet_allocation')).toMatchObject({
      status: 'successful',
      direction: 'internal',
      amount: { amountMinor: '10000000' },
      destination: { type: 'wallet', name: 'Savings' },
    });
    expect(byType(transactions, 'beneficiary_transfer')).toMatchObject({
      status: 'pending',
      direction: 'out',
      amount: { amountMinor: '5000000' },
      destination: { type: 'beneficiary', name: 'Mama', detail: 'Guaranty Trust Bank ••••6789' },
      receiptAvailable: false,
    });

    await client.withdraw(savings.id, '2500000');
    const withdrawal = byType((await client.list()).transactions, 'wallet_withdrawal');
    expect(withdrawal).toMatchObject({ direction: 'internal', amount: { amountMinor: '2500000' } });
  });

  it('filters by type, status, wallet, beneficiary, date and search', async () => {
    const { client, savings, mama } = await splitUser();

    expect((await client.list({ type: 'salary_received' })).total).toBe(1);
    expect((await client.list({ status: 'pending' })).transactions).toMatchObject([
      { type: 'beneficiary_transfer' },
    ]);
    expect((await client.list({ walletId: savings.id })).transactions).toMatchObject([
      { type: 'wallet_allocation' },
    ]);
    expect((await client.list({ beneficiaryId: mama.id })).transactions).toMatchObject([
      { type: 'beneficiary_transfer' },
    ]);
    expect((await client.list({ search: 'acme' })).transactions).toMatchObject([
      { type: 'salary_received' },
    ]);
    // LIKE wildcards are taken literally.
    expect((await client.list({ search: '%' })).total).toBe(0);
    const [first] = (await client.list()).transactions;
    if (!first) throw new Error('No transactions');
    expect((await client.list({ search: first.id.slice(0, 8).toUpperCase() })).total).toBe(1);

    expect((await client.list({ from: today(), to: today() })).total).toBe(3);
    expect((await client.list({ to: '2020-01-31' })).total).toBe(0);
    expect((await client.list({ limit: '1', offset: '1' })).transactions).toHaveLength(1);

    const invalid = await client
      .get('/v1/transactions')
      .query({ from: '2026-02-01', to: '2026-01-01' });
    expect(invalid.status).toBe(400);
    expect(invalid.body.error.fields).toHaveProperty('to');
    await client.get('/v1/transactions').query({ unknown: '1' }).expect(400);
  });

  it('shows a failed transfer and its reversal, and never duplicates a repeated event', async () => {
    const { client } = await splitUser();
    await transferWebhook('transfer-failed');
    await transferWebhook('transfer-failed');

    const { transactions, total } = await client.list();
    expect(total).toBe(4);
    const failed = byType(transactions, 'beneficiary_transfer');
    const reversal = byType(transactions, 'reversal');
    expect(failed).toMatchObject({ status: 'failed', direction: 'out', receiptAvailable: false });
    expect(reversal).toMatchObject({
      status: 'successful',
      direction: 'in',
      amount: { amountMinor: '5000000' },
      description: 'Returned from Mama',
    });
    if (!failed || !reversal) throw new Error('Missing rows');

    const detail = (await client.get(`/v1/transactions/${failed.id}`).expect(200)).body;
    expect(detail).toMatchObject({
      relatedTransactionId: reversal.id,
      narration: 'Monthly upkeep',
      split: { ruleName: 'Rule 1' },
    });
    expect(detail.statusNote).toContain('Account is dormant');
    expect(detail.statusNote).toContain('Run Now');
    const returned = (await client.get(`/v1/transactions/${reversal.id}`).expect(200)).body;
    expect(returned.relatedTransactionId).toBe(failed.id);

    const receipt = await client.get(`/v1/transactions/${failed.id}/receipt`).expect(409);
    expect(receipt.body.error.code).toBe('RECEIPT_UNAVAILABLE');
  });

  it('shows the provider reference and fee of a settled transfer', async () => {
    const { client } = await splitUser();
    await transferWebhook('transfer-success');

    const row = byType((await client.list()).transactions, 'beneficiary_transfer');
    const detail = (await client.get(`/v1/transactions/${row?.id ?? ''}`).expect(200)).body;
    expect(detail).toMatchObject({
      status: 'successful',
      receiptAvailable: true,
      fee: { amountMinor: '2500' },
      statusNote: null,
    });
    expect(detail.providerReference).toMatch(/^TRF_/);
    expect(detail.completedAt).not.toBeNull();
  });

  it('shows no fee when the provider charged none', async () => {
    const { client } = await splitUser();
    const allocation = byType((await client.list()).transactions, 'wallet_allocation');
    const detail = (await client.get(`/v1/transactions/${allocation?.id ?? ''}`).expect(200)).body;
    expect(detail.fee).toBeNull();
  });

  it("never shows one user's transactions to another", async () => {
    const { client } = await splitUser();
    const [mine] = (await client.list()).transactions;
    const bola = newUser({ email: 'bola@example.com', firstName: 'Bola' });
    await registerAndVerify(ctx, bola);
    const other = as((await login(ctx, bola)).accessToken);

    expect((await other.list()).total).toBe(0);
    await other.get(`/v1/transactions/${mine?.id ?? ''}`).expect(404);
    await other.get(`/v1/transactions/${mine?.id ?? ''}/receipt`).expect(404);
    await request(ctx.app).get('/v1/transactions').expect(401);
  });
});

describe('receipts and statements', () => {
  it('downloads a PDF receipt for a successful transaction', async () => {
    const { client } = await splitUser();
    const salary = byType((await client.list()).transactions, 'salary_received');

    const res = await client
      .get(`/v1/transactions/${salary?.id ?? ''}/receipt`)
      .buffer(true)
      .expect(200);
    expect(res.headers['content-type']).toBe('application/pdf');
    expect(res.headers['content-disposition']).toBe(
      `attachment; filename=paysplit-receipt-${salary?.id ?? ''}.pdf`,
    );
    expect(res.headers['cache-control']).toBe('no-store');
    expect((res.body as Buffer).subarray(0, 5).toString()).toBe('%PDF-');
  });

  it('builds a CSV statement whose totals reconcile with the ledger', async () => {
    const { client } = await splitUser();
    await transferWebhook('transfer-failed');

    const res = await client.statement({ from: today(), to: today(), format: 'csv' }).expect(200);
    expect(res.headers['content-type']).toBe('text/csv; charset=utf-8');
    expect(res.headers['cache-control']).toBe('no-store');
    const lines = res.text
      .replace(/^\uFEFF/, '')
      .trim()
      .split('\r\n');
    // Header, opening balance, 4 transactions, closing balance.
    expect(lines).toHaveLength(7);
    expect(lines[1]).toContain('"Opening balance');
    expect(lines[1]).toContain('"0.00"');
    const closing = await client.moneyTotal();
    expect(closing).toBe(BigInt(SALARY));
    expect(lines[6]).toContain(`"Closing balance on ${today()}"`);
    expect(lines[6]?.endsWith('"500000.00","NGN"')).toBe(true);
  });

  it('neutralises spreadsheet formulas in names users typed', async () => {
    const client = await readyUser();
    const wallet = await client.wallet('=HYPERLINK("http://evil")');
    await client.rule(
      { type: 'wallet', id: wallet.id },
      { method: 'percentage', basisPoints: 1000 },
    );
    await payIn();

    const csv = (await client.statement({ from: today(), to: today(), format: 'csv' }).expect(200))
      .text;
    expect(csv).not.toMatch(/(^|,)"=/m);
    expect(csv).toContain('"\'=HYPERLINK(""http://evil"")"');
  });

  it('carries earlier money into the opening balance', async () => {
    const { client } = await splitUser();
    const tomorrow = lagosDayOf(new Date(Date.now() + 24 * 60 * 60 * 1000));

    const csv = (
      await client.statement({ from: tomorrow, to: tomorrow, format: 'csv' }).expect(200)
    ).text;
    const lines = csv
      .replace(/^\uFEFF/, '')
      .trim()
      .split('\r\n');
    expect(lines).toHaveLength(3);
    // Pending transfers count as money out, so ₦450,000 is left of the ₦500,000.
    expect(lines[1]).toContain('"450000.00"');
    expect(lines[2]).toContain('"450000.00"');
  });

  it('builds a PDF statement and rejects bad periods', async () => {
    const { client } = await splitUser();
    const res = await client
      .statement({ from: today(), to: today(), format: 'pdf' })
      .buffer(true)
      .expect(200);
    expect(res.headers['content-type']).toBe('application/pdf');
    expect(res.headers['content-disposition']).toBe(
      `attachment; filename=paysplit-statement-${today()}-to-${today()}.pdf`,
    );
    expect((res.body as Buffer).subarray(0, 5).toString()).toBe('%PDF-');

    const reversed = await client.statement({
      from: '2026-02-01',
      to: '2026-01-01',
      format: 'pdf',
    });
    expect(reversed.status).toBe(400);
    const tooLong = await client.statement({ from: '2025-01-01', to: '2026-01-02', format: 'csv' });
    expect(tooLong.status).toBe(400);
    expect(tooLong.body.error.fields.to).toContain('366');
    await client.statement({ from: today(), to: today(), format: 'xlsx' }).expect(400);
  });
});
