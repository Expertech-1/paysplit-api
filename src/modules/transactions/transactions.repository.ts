import {
  and,
  asc,
  count,
  desc,
  eq,
  getViewSelectedFields,
  gte,
  ilike,
  lt,
  or,
  sql,
  type SQL,
} from 'drizzle-orm';
import type { Executor } from '../../db/client.js';
import { containing } from '../../db/like.js';
import {
  beneficiaries,
  ledgerAccounts,
  ledgerEntries,
  ledgerTransactions,
  salaryReceipts,
  splitAllocations,
  transfers,
  userTransactions,
  wallets,
  type BeneficiaryCategory,
  type SalaryReceipt,
  type SplitAllocation,
  type Transfer,
  type TransactionStatus,
  type TransactionType,
  type UserTransaction,
  type WalletCategory,
} from '../../db/schema/index.js';

/** A history row with the records it came from. Always scoped to one user. */
export interface TransactionRow {
  transaction: UserTransaction;
  wallet: { name: string; category: WalletCategory } | null;
  beneficiaryCategory: BeneficiaryCategory | null;
  allocation: SplitAllocation | null;
  transfer: Transfer | null;
  receipt: SalaryReceipt | null;
}

export interface TransactionFilter {
  type?: TransactionType | undefined;
  status?: TransactionStatus | undefined;
  walletId?: string | undefined;
  beneficiaryId?: string | undefined;
  /** Booked at or after. */
  from?: Date | undefined;
  /** Booked before. */
  to?: Date | undefined;
  search?: string | undefined;
}

const rowColumns = {
  transaction: getViewSelectedFields(userTransactions),
  wallet: { name: wallets.name, category: wallets.category },
  beneficiaryCategory: beneficiaries.category,
  allocation: splitAllocations,
  transfer: transfers,
  receipt: salaryReceipts,
};

/** The view joined to the records each row came from (left joins: one row per transaction). */
function selectRows(db: Executor) {
  return db
    .select(rowColumns)
    .from(userTransactions)
    .leftJoin(wallets, eq(wallets.id, userTransactions.walletId))
    .leftJoin(beneficiaries, eq(beneficiaries.id, userTransactions.beneficiaryId))
    .leftJoin(splitAllocations, eq(splitAllocations.id, userTransactions.allocationId))
    .leftJoin(transfers, eq(transfers.id, userTransactions.transferId))
    .leftJoin(salaryReceipts, eq(salaryReceipts.id, userTransactions.salaryReceiptId));
}

function conditionsFor(userId: string, filter: TransactionFilter): SQL | undefined {
  const conditions: SQL[] = [eq(userTransactions.userId, userId)];
  if (filter.type) conditions.push(eq(userTransactions.type, filter.type));
  if (filter.status) conditions.push(eq(userTransactions.status, filter.status));
  if (filter.walletId) conditions.push(eq(userTransactions.walletId, filter.walletId));
  if (filter.beneficiaryId) {
    conditions.push(eq(userTransactions.beneficiaryId, filter.beneficiaryId));
  }
  if (filter.from) conditions.push(gte(userTransactions.createdAt, filter.from));
  if (filter.to) conditions.push(lt(userTransactions.createdAt, filter.to));
  if (filter.search) {
    const pattern = containing(filter.search);
    const match = or(
      ilike(sql`${userTransactions.id}::text`, pattern),
      ilike(userTransactions.description, pattern),
      ilike(splitAllocations.destinationName, pattern),
      ilike(wallets.name, pattern),
      ilike(transfers.providerTransferCode, pattern),
      ilike(salaryReceipts.providerReference, pattern),
      ilike(salaryReceipts.senderName, pattern),
    );
    if (match) conditions.push(match);
  }
  return and(...conditions);
}

/** The user's transactions, newest first. */
export async function listTransactions(
  db: Executor,
  userId: string,
  filter: TransactionFilter & { limit: number; offset: number },
): Promise<{ rows: TransactionRow[]; total: number }> {
  const where = conditionsFor(userId, filter);
  const rows = await selectRows(db)
    .where(where)
    .orderBy(desc(userTransactions.createdAt), desc(userTransactions.id))
    .limit(filter.limit)
    .offset(filter.offset);
  // The joins the search conditions use.
  const [totals] = await db
    .select({ total: count() })
    .from(userTransactions)
    .leftJoin(wallets, eq(wallets.id, userTransactions.walletId))
    .leftJoin(splitAllocations, eq(splitAllocations.id, userTransactions.allocationId))
    .leftJoin(transfers, eq(transfers.id, userTransactions.transferId))
    .leftJoin(salaryReceipts, eq(salaryReceipts.id, userTransactions.salaryReceiptId))
    .where(where);
  return { rows, total: totals?.total ?? 0 };
}

export async function findTransaction(
  db: Executor,
  userId: string,
  id: string,
): Promise<TransactionRow | undefined> {
  const [row] = await selectRows(db)
    .where(and(eq(userTransactions.userId, userId), eq(userTransactions.id, id)))
    .limit(1);
  return row;
}

/** The user's transactions booked in [from, to), oldest first; at most `limit`. */
export async function listTransactionsBetween(
  db: Executor,
  userId: string,
  period: { currency: string; from: Date; to: Date; limit: number },
): Promise<TransactionRow[]> {
  return selectRows(db)
    .where(
      and(
        eq(userTransactions.userId, userId),
        eq(userTransactions.currency, period.currency),
        gte(userTransactions.createdAt, period.from),
        lt(userTransactions.createdAt, period.to),
      ),
    )
    .orderBy(asc(userTransactions.createdAt), asc(userTransactions.id))
    .limit(period.limit);
}

/**
 * The user's money (salary account and wallets together) just before a moment, from the ledger.
 * User accounts are credit-normal, so the balance is the negated sum of their entries.
 */
export async function getUserBalanceBefore(
  db: Executor,
  userId: string,
  currency: string,
  before: Date,
): Promise<bigint> {
  const [row] = await db
    .select({ sum: sql<string>`coalesce(sum(${ledgerEntries.amountMinor}), 0)` })
    .from(ledgerEntries)
    .innerJoin(ledgerAccounts, eq(ledgerAccounts.id, ledgerEntries.accountId))
    .innerJoin(ledgerTransactions, eq(ledgerTransactions.id, ledgerEntries.transactionId))
    .where(
      and(
        eq(ledgerAccounts.userId, userId),
        eq(ledgerAccounts.currency, currency),
        lt(ledgerTransactions.createdAt, before),
      ),
    );
  return -BigInt(row?.sum ?? '0');
}
