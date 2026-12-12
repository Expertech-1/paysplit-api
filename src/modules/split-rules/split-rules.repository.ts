import { and, asc, eq, inArray, isNull, type SQL } from 'drizzle-orm';
import type { Executor } from '../../db/client.js';
import {
  beneficiaries,
  splitRules,
  wallets,
  type SplitRule,
  type SplitRuleStatus,
} from '../../db/schema/index.js';

/** A rule with the name and category of its destination. */
export interface SplitRuleWithDestination {
  rule: SplitRule;
  destinationName: string;
  destinationCategory: string;
}

export type SplitRuleFields = Pick<
  SplitRule,
  'name' | 'method' | 'amountMinor' | 'basisPoints' | 'priority'
>;

const live = (userId: string) => and(eq(splitRules.userId, userId), isNull(splitRules.deletedAt));

/** FR-15 execution order: priority, then the earlier rule, then id so ties never wobble. */
export const EXECUTION_ORDER = [
  asc(splitRules.priority),
  asc(splitRules.createdAt),
  asc(splitRules.id),
];

function selectWithDestination(db: Executor, where: SQL | undefined) {
  return db
    .select({
      rule: splitRules,
      walletName: wallets.name,
      walletCategory: wallets.category,
      beneficiaryName: beneficiaries.name,
      beneficiaryCategory: beneficiaries.category,
    })
    .from(splitRules)
    .leftJoin(wallets, eq(wallets.id, splitRules.walletId))
    .leftJoin(beneficiaries, eq(beneficiaries.id, splitRules.beneficiaryId))
    .where(where)
    .orderBy(...EXECUTION_ORDER);
}

type JoinedRow = Awaited<ReturnType<typeof selectWithDestination>>[number];

function withDestination(row: JoinedRow): SplitRuleWithDestination {
  return {
    rule: row.rule,
    destinationName: row.walletName ?? row.beneficiaryName ?? '',
    destinationCategory: row.walletCategory ?? row.beneficiaryCategory ?? '',
  };
}

export async function listSplitRules(
  db: Executor,
  userId: string,
  status?: SplitRuleStatus,
): Promise<SplitRuleWithDestination[]> {
  const rows = await selectWithDestination(
    db,
    and(live(userId), status && eq(splitRules.status, status)),
  );
  return rows.map(withDestination);
}

export async function findSplitRule(
  db: Executor,
  userId: string,
  id: string,
): Promise<SplitRuleWithDestination | undefined> {
  const [row] = await selectWithDestination(db, and(live(userId), eq(splitRules.id, id)));
  return row && withDestination(row);
}

/** Undefined when the destination already has a live rule. */
export async function insertSplitRule(
  db: Executor,
  row: SplitRuleFields &
    Pick<SplitRule, 'userId' | 'destinationType' | 'walletId' | 'beneficiaryId' | 'currency'>,
): Promise<SplitRule | undefined> {
  const [inserted] = await db.insert(splitRules).values(row).onConflictDoNothing().returning();
  return inserted;
}

/** Undefined when the rule does not exist for this user. */
export async function updateSplitRule(
  db: Executor,
  userId: string,
  id: string,
  changes: Partial<SplitRuleFields>,
): Promise<SplitRule | undefined> {
  const [updated] = await db
    .update(splitRules)
    .set(changes)
    .where(and(live(userId), eq(splitRules.id, id)))
    .returning();
  return updated;
}

/** Moves the rule to `to` only from one of `from`; undefined when it is not in one of them. */
export async function updateSplitRuleStatus(
  db: Executor,
  userId: string,
  id: string,
  { from, to }: { from: readonly SplitRuleStatus[]; to: SplitRuleStatus },
): Promise<SplitRule | undefined> {
  const [updated] = await db
    .update(splitRules)
    .set({ status: to })
    .where(and(live(userId), eq(splitRules.id, id), inArray(splitRules.status, [...from])))
    .returning();
  return updated;
}

export async function softDeleteSplitRule(
  db: Executor,
  userId: string,
  id: string,
  at: Date,
): Promise<SplitRule | undefined> {
  const [deleted] = await db
    .update(splitRules)
    .set({ deletedAt: at })
    .where(and(live(userId), eq(splitRules.id, id)))
    .returning();
  return deleted;
}

/** Removes the live rule of a wallet or beneficiary that is being removed, if it has one. */
export async function softDeleteSplitRuleOfDestination(
  db: Executor,
  destination: { walletId: string } | { beneficiaryId: string },
  at: Date,
): Promise<SplitRule | undefined> {
  const match =
    'walletId' in destination
      ? eq(splitRules.walletId, destination.walletId)
      : eq(splitRules.beneficiaryId, destination.beneficiaryId);
  const [deleted] = await db
    .update(splitRules)
    .set({ deletedAt: at })
    .where(and(match, isNull(splitRules.deletedAt)))
    .returning();
  return deleted;
}
