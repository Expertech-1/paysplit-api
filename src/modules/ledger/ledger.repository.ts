import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { Database, Executor } from '../../db/client.js';
import {
  ledgerAccounts,
  ledgerEntries,
  ledgerTransactions,
  type LedgerAccountKind,
} from '../../db/schema/index.js';
import {
  assertBalancedPosting,
  type Posting,
  type PostingLine,
} from '../../core/ledger/posting.js';

export async function createLedgerAccount(
  db: Executor,
  account: { userId: string | null; kind: LedgerAccountKind; currency: string },
): Promise<string> {
  const [created] = await db
    .insert(ledgerAccounts)
    .values(account)
    .returning({ id: ledgerAccounts.id });
  if (!created) throw new Error('Ledger account insert returned no row');
  return created.id;
}

/**
 * The platform account of a kind and currency (settlement, fees, clearing), created on first
 * use. A concurrent first use is safe: the unique index keeps one row.
 */
export async function findOrCreatePlatformAccount(
  db: Executor,
  kind: Extract<LedgerAccountKind, 'provider_settlement' | 'fees' | 'beneficiary_clearing'>,
  currency: string,
): Promise<string> {
  await db.insert(ledgerAccounts).values({ userId: null, kind, currency }).onConflictDoNothing();
  const [account] = await db
    .select({ id: ledgerAccounts.id })
    .from(ledgerAccounts)
    .where(
      and(
        isNull(ledgerAccounts.userId),
        eq(ledgerAccounts.kind, kind),
        eq(ledgerAccounts.currency, currency),
      ),
    )
    .limit(1);
  if (!account) throw new Error(`Platform ledger account ${kind} ${currency} is missing`);
  return account.id;
}

/** Writes a transaction and its entries atomically in a transaction of its own. */
export async function postLedgerTransaction(db: Database, posting: Posting): Promise<string> {
  return db.transaction((tx) => insertLedgerPosting(tx, posting));
}

/**
 * Writes a transaction and its entries inside the caller's database transaction. The balance
 * is checked here and again by the database at commit. A repeated reference fails on the unique
 * index, so a retried posting can never apply twice.
 */
export async function insertLedgerPosting(tx: Executor, posting: Posting): Promise<string> {
  assertBalancedPosting(posting);
  const [transaction] = await tx
    .insert(ledgerTransactions)
    .values({
      reference: posting.reference,
      kind: posting.kind,
      currency: posting.currency,
      reversesTransactionId: posting.reversesTransactionId ?? null,
      description: posting.description ?? null,
    })
    .returning({ id: ledgerTransactions.id });
  if (!transaction) throw new Error('Ledger transaction insert returned no row');

  await tx.insert(ledgerEntries).values(
    posting.lines.map((line) => ({
      transactionId: transaction.id,
      accountId: line.accountId,
      amountMinor: line.amountMinor,
      currency: posting.currency,
    })),
  );
  return transaction.id;
}

/** Balance derived from entries (debits positive). Never stored. */
export async function getLedgerAccountBalance(db: Executor, accountId: string): Promise<bigint> {
  const [row] = await db
    .select({ balance: sql<string>`coalesce(sum(${ledgerEntries.amountMinor}), 0)` })
    .from(ledgerEntries)
    .where(eq(ledgerEntries.accountId, accountId));
  return BigInt(row?.balance ?? '0');
}

/** Balances of several accounts in one query (debits positive); accounts with no entries are 0. */
export async function getLedgerAccountBalances(
  db: Executor,
  accountIds: readonly string[],
): Promise<Map<string, bigint>> {
  const balances = new Map(accountIds.map((id) => [id, 0n]));
  if (accountIds.length === 0) return balances;
  const rows = await db
    .select({
      accountId: ledgerEntries.accountId,
      balance: sql<string>`sum(${ledgerEntries.amountMinor})`,
    })
    .from(ledgerEntries)
    .where(inArray(ledgerEntries.accountId, [...accountIds]))
    .groupBy(ledgerEntries.accountId);
  for (const row of rows) balances.set(row.accountId, BigInt(row.balance));
  return balances;
}

/** The id of the transaction with this reference, if it was posted. */
export async function findLedgerTransactionId(
  db: Executor,
  reference: string,
): Promise<string | undefined> {
  const [row] = await db
    .select({ id: ledgerTransactions.id })
    .from(ledgerTransactions)
    .where(eq(ledgerTransactions.reference, reference))
    .limit(1);
  return row?.id;
}

/** A posted transaction's currency and lines, to build its reversal. */
export async function getLedgerTransaction(
  db: Executor,
  id: string,
): Promise<{ id: string; currency: string; lines: PostingLine[] }> {
  const [transaction] = await db
    .select({ currency: ledgerTransactions.currency })
    .from(ledgerTransactions)
    .where(eq(ledgerTransactions.id, id))
    .limit(1);
  if (!transaction) throw new Error(`Ledger transaction ${id} does not exist`);
  const lines = await db
    .select({ accountId: ledgerEntries.accountId, amountMinor: ledgerEntries.amountMinor })
    .from(ledgerEntries)
    .where(eq(ledgerEntries.transactionId, id))
    .orderBy(ledgerEntries.id);
  return { id, currency: transaction.currency, lines };
}
