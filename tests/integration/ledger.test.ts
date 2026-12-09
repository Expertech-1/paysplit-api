import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { reversalOf } from '../../src/core/ledger/posting.js';
import { auditEvents, ledgerEntries, ledgerTransactions } from '../../src/db/schema/index.js';
import {
  createLedgerAccount,
  getLedgerAccountBalance,
  postLedgerTransaction,
} from '../../src/modules/ledger/ledger.repository.js';
import { useTestApp } from '../support/test-app.js';

const ctx = useTestApp();

async function accounts(currency = 'NGN') {
  return {
    settlement: await createLedgerAccount(ctx.db, {
      userId: null,
      kind: 'provider_settlement',
      currency,
    }),
    salary: await createLedgerAccount(ctx.db, { userId: null, kind: 'salary', currency }),
  };
}

const salaryReceipt = (settlement: string, salary: string, reference = 'salary:1') => ({
  reference,
  kind: 'salary_receipt' as const,
  currency: 'NGN',
  lines: [
    { accountId: settlement, amountMinor: 50_000_000n },
    { accountId: salary, amountMinor: -50_000_000n },
  ],
});

/** Postgres error text, unwrapped from drizzle's query error. */
async function dbError(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    const cause = (error as { cause?: { message?: string } }).cause;
    return cause?.message ?? (error as Error).message;
  }
  throw new Error('Expected the database to reject the statement');
}

describe('ledger', () => {
  it('posts a balanced transaction and derives balances from entries', async () => {
    const { settlement, salary } = await accounts();
    await postLedgerTransaction(ctx.db, salaryReceipt(settlement, salary));

    expect(await getLedgerAccountBalance(ctx.db, salary)).toBe(-50_000_000n);
    expect(await getLedgerAccountBalance(ctx.db, settlement)).toBe(50_000_000n);
  });

  it('applies a reference only once', async () => {
    const { settlement, salary } = await accounts();
    await postLedgerTransaction(ctx.db, salaryReceipt(settlement, salary));
    expect(await dbError(postLedgerTransaction(ctx.db, salaryReceipt(settlement, salary)))).toMatch(
      /ledger_transactions_reference_key/,
    );
    expect(await getLedgerAccountBalance(ctx.db, salary)).toBe(-50_000_000n);
  });

  it('reverses with a new transaction instead of editing history', async () => {
    const { settlement, salary } = await accounts();
    const posting = salaryReceipt(settlement, salary);
    const id = await postLedgerTransaction(ctx.db, posting);
    await postLedgerTransaction(ctx.db, reversalOf({ id, ...posting }, `reversal:${id}`));

    expect(await getLedgerAccountBalance(ctx.db, salary)).toBe(0n);
    expect(await ctx.db.select().from(ledgerEntries)).toHaveLength(4);
    expect(
      await dbError(
        postLedgerTransaction(ctx.db, reversalOf({ id, ...posting }, 'reversal:again')),
      ),
    ).toMatch(/ledger_transactions_reverses_key/);
  });

  it('rejects an unbalanced transaction at commit, even when the app check is bypassed', async () => {
    const { settlement, salary } = await accounts();
    const error = await dbError(
      ctx.db.transaction(async (tx) => {
        const transactionId = randomUUID();
        await tx.insert(ledgerTransactions).values({
          id: transactionId,
          reference: 'bad',
          kind: 'salary_receipt',
          currency: 'NGN',
        });
        await tx.insert(ledgerEntries).values([
          { transactionId, accountId: settlement, amountMinor: 100n, currency: 'NGN' },
          { transactionId, accountId: salary, amountMinor: -99n, currency: 'NGN' },
        ]);
      }),
    );
    expect(error).toMatch(/does not balance/);
    expect(await ctx.db.select().from(ledgerTransactions)).toHaveLength(0);
  });

  it('rejects a single-entry transaction and mixed currencies', async () => {
    const ngn = await accounts('NGN');
    const usd = await createLedgerAccount(ctx.db, { userId: null, kind: 'fees', currency: 'USD' });

    const insert = (lines: { accountId: string; amountMinor: bigint; currency: string }[]) =>
      ctx.db.transaction(async (tx) => {
        const transactionId = randomUUID();
        await tx.insert(ledgerTransactions).values({
          id: transactionId,
          reference: randomUUID(),
          kind: 'salary_receipt',
          currency: 'NGN',
        });
        await tx.insert(ledgerEntries).values(lines.map((line) => ({ ...line, transactionId })));
      });

    expect(
      await dbError(insert([{ accountId: ngn.salary, amountMinor: 5n, currency: 'NGN' }])),
    ).toMatch(/at least two entries/);
    expect(
      await dbError(
        insert([
          { accountId: ngn.salary, amountMinor: 5n, currency: 'NGN' },
          { accountId: usd, amountMinor: -5n, currency: 'NGN' },
        ]),
      ),
    ).toMatch(/mixes currencies/);
  });

  it('refuses to update or delete ledger rows and audit events', async () => {
    const { settlement, salary } = await accounts();
    await postLedgerTransaction(ctx.db, salaryReceipt(settlement, salary));
    await ctx.db.insert(auditEvents).values({ action: 'auth.login_succeeded' });

    expect(await dbError(ctx.db.update(ledgerEntries).set({ amountMinor: 1n }))).toMatch(
      /append-only/,
    );
    expect(await dbError(ctx.db.delete(ledgerEntries))).toMatch(/append-only/);
    expect(await dbError(ctx.db.update(ledgerTransactions).set({ description: 'x' }))).toMatch(
      /append-only/,
    );
    expect(await dbError(ctx.db.delete(auditEvents))).toMatch(/append-only/);
  });

  it('keeps row level security on for every table', async () => {
    const result = await ctx.db.execute<{ relname: string }>(
      sql`select relname from pg_class where relnamespace = 'public'::regnamespace and relkind = 'r' and not relrowsecurity and relname <> '__drizzle_migrations'`,
    );
    expect(result.rows).toEqual([]);
  });
});
