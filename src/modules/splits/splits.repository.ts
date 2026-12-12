import { and, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { Executor } from '../../db/client.js';
import {
  beneficiaries,
  salaryReceiptSplits,
  salaryReceipts,
  splitAllocations,
  splitExecutions,
  splitRules,
  transfers,
  wallets,
  type Beneficiary,
  type SplitAllocation,
  type SplitExecution,
  type SplitRule,
  type Transfer,
  type Wallet,
} from '../../db/schema/index.js';
import { EXECUTION_ORDER } from '../split-rules/split-rules.repository.js';

/** An active rule with its live destination, locked for the split that uses it. */
export type RunnableRule =
  | { rule: SplitRule; destination: { type: 'wallet'; wallet: Wallet } }
  | { rule: SplitRule; destination: { type: 'beneficiary'; beneficiary: Beneficiary } };

/**
 * The user's active rules whose destination still exists, in execution order. A split locks the
 * destinations (shared) so none is removed while it pays into them; a removal that committed
 * first drops its rule here. A preview reads without locking.
 */
export async function findRunnableRules(
  db: Executor,
  userId: string,
  { lock }: { lock: boolean },
): Promise<RunnableRule[]> {
  const rules = await db
    .select()
    .from(splitRules)
    .where(
      and(
        eq(splitRules.userId, userId),
        eq(splitRules.status, 'active'),
        isNull(splitRules.deletedAt),
      ),
    )
    .orderBy(...EXECUTION_ORDER);
  if (rules.length === 0) return [];

  const walletIds = rules.flatMap((rule) => (rule.walletId ? [rule.walletId] : []));
  const beneficiaryIds = rules.flatMap((rule) => (rule.beneficiaryId ? [rule.beneficiaryId] : []));
  const walletQuery = db
    .select()
    .from(wallets)
    .where(
      and(inArray(wallets.id, walletIds), eq(wallets.userId, userId), isNull(wallets.deletedAt)),
    )
    .orderBy(wallets.id);
  const destinationWallets = walletIds.length
    ? await (lock ? walletQuery.for('share') : walletQuery)
    : [];
  const beneficiaryQuery = db
    .select()
    .from(beneficiaries)
    .where(
      and(
        inArray(beneficiaries.id, beneficiaryIds),
        eq(beneficiaries.userId, userId),
        isNull(beneficiaries.deletedAt),
      ),
    )
    .orderBy(beneficiaries.id);
  const destinationBeneficiaries = beneficiaryIds.length
    ? await (lock ? beneficiaryQuery.for('share') : beneficiaryQuery)
    : [];
  const walletById = new Map(destinationWallets.map((wallet) => [wallet.id, wallet]));
  const beneficiaryById = new Map(destinationBeneficiaries.map((row) => [row.id, row]));

  return rules.flatMap((rule): RunnableRule[] => {
    const wallet = rule.walletId ? walletById.get(rule.walletId) : undefined;
    if (wallet) return [{ rule, destination: { type: 'wallet', wallet } }];
    const beneficiary = rule.beneficiaryId ? beneficiaryById.get(rule.beneficiaryId) : undefined;
    if (beneficiary) return [{ rule, destination: { type: 'beneficiary', beneficiary } }];
    return [];
  });
}

/** Undefined when an automatic run for this pay cycle already exists. */
export async function insertSplitExecution(
  db: Executor,
  row: Omit<SplitExecution, 'id' | 'createdAt' | 'updatedAt'>,
): Promise<SplitExecution | undefined> {
  const [inserted] = await db.insert(splitExecutions).values(row).onConflictDoNothing().returning();
  return inserted;
}

export async function insertSplitAllocation(
  db: Executor,
  row: Omit<SplitAllocation, 'id' | 'createdAt' | 'updatedAt'>,
): Promise<SplitAllocation> {
  const [inserted] = await db.insert(splitAllocations).values(row).returning();
  if (!inserted) throw new Error('Split allocation insert returned no row');
  return inserted;
}

export async function insertTransfer(
  db: Executor,
  row: Omit<
    Transfer,
    | 'id'
    | 'status'
    | 'providerTransferCode'
    | 'feeMinor'
    | 'failureReason'
    | 'initiatedAt'
    | 'completedAt'
    | 'createdAt'
    | 'updatedAt'
  >,
): Promise<Transfer> {
  const [inserted] = await db.insert(transfers).values(row).returning();
  if (!inserted) throw new Error('Transfer insert returned no row');
  return inserted;
}

export async function findAutomaticExecution(
  db: Executor,
  userId: string,
  payCycle: string,
): Promise<SplitExecution | undefined> {
  const [row] = await db
    .select()
    .from(splitExecutions)
    .where(
      and(
        eq(splitExecutions.userId, userId),
        eq(splitExecutions.trigger, 'automatic'),
        eq(splitExecutions.payCycle, payCycle),
      ),
    )
    .limit(1);
  return row;
}

export async function findExecutionByIdempotencyKey(
  db: Executor,
  userId: string,
  idempotencyKey: string,
): Promise<SplitExecution | undefined> {
  const [row] = await db
    .select()
    .from(splitExecutions)
    .where(
      and(eq(splitExecutions.userId, userId), eq(splitExecutions.idempotencyKey, idempotencyKey)),
    )
    .limit(1);
  return row;
}

export async function findExecution(
  db: Executor,
  userId: string,
  id: string,
): Promise<SplitExecution | undefined> {
  const [row] = await db
    .select()
    .from(splitExecutions)
    .where(and(eq(splitExecutions.id, id), eq(splitExecutions.userId, userId)))
    .limit(1);
  return row;
}

export async function listExecutions(
  db: Executor,
  userId: string,
  limit: number,
): Promise<SplitExecution[]> {
  return db
    .select()
    .from(splitExecutions)
    .where(eq(splitExecutions.userId, userId))
    .orderBy(desc(splitExecutions.createdAt), desc(splitExecutions.id))
    .limit(limit);
}

/** Allocations of the given executions in execution order, each with its transfer if any. */
export async function listAllocations(
  db: Executor,
  executionIds: readonly string[],
): Promise<{ allocation: SplitAllocation; transfer: Transfer | null }[]> {
  if (executionIds.length === 0) return [];
  return db
    .select({ allocation: splitAllocations, transfer: transfers })
    .from(splitAllocations)
    .leftJoin(transfers, eq(transfers.allocationId, splitAllocations.id))
    .where(inArray(splitAllocations.executionId, [...executionIds]))
    .orderBy(splitAllocations.createdAt, splitAllocations.priority, splitAllocations.id);
}

export async function findTransfer(db: Executor, id: string): Promise<Transfer | undefined> {
  const [row] = await db.select().from(transfers).where(eq(transfers.id, id)).limit(1);
  return row;
}

export async function findTransferForUpdate(
  db: Executor,
  id: string,
): Promise<Transfer | undefined> {
  const [row] = await db
    .select()
    .from(transfers)
    .where(eq(transfers.id, id))
    .limit(1)
    .for('update');
  return row;
}

export async function updateTransfer(
  db: Executor,
  id: string,
  changes: Partial<
    Pick<
      Transfer,
      | 'status'
      | 'providerTransferCode'
      | 'feeMinor'
      | 'failureReason'
      | 'initiatedAt'
      | 'completedAt'
    >
  >,
): Promise<void> {
  await db.update(transfers).set(changes).where(eq(transfers.id, id));
}

export async function findAllocation(db: Executor, id: string): Promise<SplitAllocation> {
  const [row] = await db
    .select()
    .from(splitAllocations)
    .where(eq(splitAllocations.id, id))
    .limit(1);
  if (!row) throw new Error(`Split allocation ${id} does not exist`);
  return row;
}

export async function updateAllocation(
  db: Executor,
  id: string,
  changes: Partial<Pick<SplitAllocation, 'status' | 'allocatedMinor'>>,
): Promise<void> {
  await db.update(splitAllocations).set(changes).where(eq(splitAllocations.id, id));
}

/** Locks the execution so two transfers settling at once recompute its status in turn. */
export async function lockExecution(db: Executor, id: string): Promise<SplitExecution> {
  const [row] = await db
    .select()
    .from(splitExecutions)
    .where(eq(splitExecutions.id, id))
    .limit(1)
    .for('update');
  if (!row) throw new Error(`Split execution ${id} does not exist`);
  return row;
}

export async function listAllocationStatuses(
  db: Executor,
  executionId: string,
): Promise<SplitAllocation['status'][]> {
  const rows = await db
    .select({ status: splitAllocations.status })
    .from(splitAllocations)
    .where(eq(splitAllocations.executionId, executionId));
  return rows.map((row) => row.status);
}

export async function updateExecution(
  db: Executor,
  id: string,
  changes: Pick<SplitExecution, 'status' | 'completedAt'>,
): Promise<void> {
  await db.update(splitExecutions).set(changes).where(eq(splitExecutions.id, id));
}

/** Claims one pay-in for its automatic split. False when a split already took it into account. */
export async function claimSalaryReceipt(
  db: Executor,
  userId: string,
  salaryReceiptId: string,
): Promise<boolean> {
  const claimed = await db
    .insert(salaryReceiptSplits)
    .values({ salaryReceiptId, userId })
    .onConflictDoNothing()
    .returning({ id: salaryReceiptSplits.salaryReceiptId });
  return claimed.length > 0;
}

/** Claims every pay-in of the user not yet claimed: Run Now splits all of their money. */
export async function claimUnsplitSalaryReceipts(db: Executor, userId: string): Promise<void> {
  await db
    .insert(salaryReceiptSplits)
    .select(
      db
        .select({
          salaryReceiptId: salaryReceipts.id,
          userId: salaryReceipts.userId,
          createdAt: sql<Date>`now()`.as('created_at'),
        })
        .from(salaryReceipts)
        .where(eq(salaryReceipts.userId, userId)),
    )
    .onConflictDoNothing();
}

/** The splits of these pay-ins (automatic or test), at most one each. */
export async function findExecutionsBySalaryReceipts(
  db: Executor,
  salaryReceiptIds: readonly string[],
): Promise<SplitExecution[]> {
  if (salaryReceiptIds.length === 0) return [];
  return db
    .select()
    .from(splitExecutions)
    .where(inArray(splitExecutions.salaryReceiptId, [...salaryReceiptIds]));
}
