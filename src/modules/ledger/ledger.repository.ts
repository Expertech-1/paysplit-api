import { eq, sql } from 'drizzle-orm';
import type { Database, Executor } from '../../db/client.js';
import {
  ledgerAccounts,
  ledgerEntries,
  ledgerTransactions,
  type LedgerAccountKind,
} from '../../db/schema/index.js';
import { assertBalancedPosting, type Posting } from '../../core/ledger/posting.js';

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
 * Writes a transaction and its entries atomically. The balance is checked here and again by
 * the database at commit. A repeated reference fails on the unique index, so a retried posting
 * can never apply twice.
 */
export async function postLedgerTransaction(db: Database, posting: Posting): Promise<string> {
  assertBalancedPosting(posting);
  return db.transaction(async (tx) => {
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
  });
}

/** Balance derived from entries (debits positive). Never stored. */
export async function getLedgerAccountBalance(db: Executor, accountId: string): Promise<bigint> {
  const [row] = await db
    .select({ balance: sql<string>`coalesce(sum(${ledgerEntries.amountMinor}), 0)` })
    .from(ledgerEntries)
    .where(eq(ledgerEntries.accountId, accountId));
  return BigInt(row?.balance ?? '0');
}
