import {
  and,
  count,
  desc,
  eq,
  gte,
  ilike,
  inArray,
  isNotNull,
  isNull,
  lt,
  or,
  sql,
  sum,
  type SQL,
} from 'drizzle-orm';
import type { Executor } from '../../db/client.js';
import {
  auditEvents,
  kycVerifications,
  salaryAccounts,
  salaryReceiptSplits,
  salaryReceipts,
  users,
  type AuditEventRecord,
  type KycStatus,
  type SalaryAccountStatus,
  type SalaryReceipt,
  type SalaryReceiptOrigin,
  type User,
} from '../../db/schema/index.js';

/** Read-only queries across users, for the admin dashboard (FR-30/31). */

interface Page {
  limit: number;
  offset: number;
}

/** `value` with LIKE's escape character and wildcards taken literally. */
function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (char) => `\\${char}`);
}

/** `value` as a LIKE pattern that matches it anywhere. */
function containing(value: string): string {
  return `%${escapeLike(value)}%`;
}

export async function countCustomers(db: Executor): Promise<{ total: number; verified: number }> {
  const [row] = await db
    .select({
      total: count(),
      verified: count(sql`case when ${kycVerifications.status} = 'approved' then 1 end`),
    })
    .from(users)
    .leftJoin(kycVerifications, eq(kycVerifications.userId, users.id))
    .where(eq(users.role, 'user'));
  return { total: row?.total ?? 0, verified: row?.verified ?? 0 };
}

export async function sumSalaryReceipts(
  db: Executor,
): Promise<{ origin: SalaryReceiptOrigin; currency: string; amountMinor: bigint }[]> {
  return db
    .select({
      origin: salaryReceipts.origin,
      currency: salaryReceipts.currency,
      amountMinor: sum(salaryReceipts.amountMinor).mapWith(BigInt),
    })
    .from(salaryReceipts)
    .groupBy(salaryReceipts.origin, salaryReceipts.currency)
    .orderBy(salaryReceipts.origin, salaryReceipts.currency);
}

export interface CustomerRow {
  user: User;
  kycStatus: KycStatus | null;
  salaryAccountStatus: SalaryAccountStatus | null;
}

const customerColumns = {
  user: users,
  kycStatus: kycVerifications.status,
  salaryAccountStatus: salaryAccounts.status,
};

/** Customers (never admins), newest first, optionally by name or email. */
export async function listCustomers(
  db: Executor,
  filter: Page & { search?: string | undefined },
): Promise<{ rows: CustomerRow[]; total: number }> {
  const conditions: SQL[] = [eq(users.role, 'user')];
  if (filter.search) {
    const pattern = containing(filter.search);
    const match = or(
      ilike(users.email, pattern),
      ilike(sql`${users.firstName} || ' ' || ${users.lastName}`, pattern),
    );
    if (match) conditions.push(match);
  }
  const where = and(...conditions);
  const rows = await db
    .select(customerColumns)
    .from(users)
    .leftJoin(kycVerifications, eq(kycVerifications.userId, users.id))
    .leftJoin(salaryAccounts, eq(salaryAccounts.userId, users.id))
    .where(where)
    .orderBy(desc(users.createdAt), desc(users.id))
    .limit(filter.limit)
    .offset(filter.offset);
  const [totals] = await db.select({ total: count() }).from(users).where(where);
  return { rows, total: totals?.total ?? 0 };
}

export async function findCustomer(db: Executor, userId: string): Promise<CustomerRow | undefined> {
  const [row] = await db
    .select(customerColumns)
    .from(users)
    .leftJoin(kycVerifications, eq(kycVerifications.userId, users.id))
    .leftJoin(salaryAccounts, eq(salaryAccounts.userId, users.id))
    .where(and(eq(users.id, userId), eq(users.role, 'user')))
    .limit(1);
  return row;
}

export async function findUsersByIds(db: Executor, ids: readonly string[]): Promise<User[]> {
  if (ids.length === 0) return [];
  return db
    .select()
    .from(users)
    .where(inArray(users.id, [...new Set(ids)]));
}

export interface ReceiptRow {
  receipt: SalaryReceipt;
  user: User;
  split: boolean;
}

export interface ReceiptFilter extends Page {
  search?: string | undefined;
  userId?: string | undefined;
  origin?: SalaryReceiptOrigin | undefined;
  splitStatus?: 'split' | 'not_split' | undefined;
  from?: string | undefined;
  to?: string | undefined;
}

const receiptColumns = {
  receipt: salaryReceipts,
  user: users,
  split: sql<boolean>`${salaryReceiptSplits.salaryReceiptId} is not null`,
};

/** Salary receipts across the platform, newest first (FR-31). */
export async function listReceipts(
  db: Executor,
  filter: ReceiptFilter,
): Promise<{ rows: ReceiptRow[]; total: number }> {
  const conditions: SQL[] = [];
  if (filter.userId) conditions.push(eq(salaryReceipts.userId, filter.userId));
  if (filter.origin) conditions.push(eq(salaryReceipts.origin, filter.origin));
  if (filter.from) conditions.push(gte(salaryReceipts.paidAt, new Date(filter.from)));
  if (filter.to) conditions.push(lt(salaryReceipts.paidAt, new Date(filter.to)));
  if (filter.splitStatus === 'split')
    conditions.push(isNotNull(salaryReceiptSplits.salaryReceiptId));
  if (filter.splitStatus === 'not_split')
    conditions.push(isNull(salaryReceiptSplits.salaryReceiptId));
  if (filter.search) {
    const pattern = containing(filter.search);
    const match = or(
      ilike(users.email, pattern),
      ilike(sql`${users.firstName} || ' ' || ${users.lastName}`, pattern),
      ilike(salaryReceipts.providerReference, pattern),
    );
    if (match) conditions.push(match);
  }
  const where = and(...conditions);
  const rows = await db
    .select(receiptColumns)
    .from(salaryReceipts)
    .innerJoin(users, eq(users.id, salaryReceipts.userId))
    .leftJoin(salaryReceiptSplits, eq(salaryReceiptSplits.salaryReceiptId, salaryReceipts.id))
    .where(where)
    .orderBy(desc(salaryReceipts.paidAt), desc(salaryReceipts.id))
    .limit(filter.limit)
    .offset(filter.offset);
  const [totals] = await db
    .select({ total: count() })
    .from(salaryReceipts)
    .innerJoin(users, eq(users.id, salaryReceipts.userId))
    .leftJoin(salaryReceiptSplits, eq(salaryReceiptSplits.salaryReceiptId, salaryReceipts.id))
    .where(where);
  return { rows, total: totals?.total ?? 0 };
}

export async function findReceipt(db: Executor, id: string): Promise<ReceiptRow | undefined> {
  const [row] = await db
    .select(receiptColumns)
    .from(salaryReceipts)
    .innerJoin(users, eq(users.id, salaryReceipts.userId))
    .leftJoin(salaryReceiptSplits, eq(salaryReceiptSplits.salaryReceiptId, salaryReceipts.id))
    .where(eq(salaryReceipts.id, id))
    .limit(1);
  return row;
}

export interface AuditFilter extends Page {
  /** An exact action, or a prefix such as "auth" for every auth action. */
  action?: string | undefined;
  actorUserId?: string | undefined;
  subjectId?: string | undefined;
  from?: string | undefined;
  to?: string | undefined;
}

/** The audit trail, newest first, with each actor where the user still exists. */
export async function listAuditEvents(
  db: Executor,
  filter: AuditFilter,
): Promise<{ rows: { event: AuditEventRecord; actor: User | null }[]; total: number }> {
  const conditions: SQL[] = [];
  if (filter.action) {
    const byAction = filter.action.includes('.')
      ? eq(auditEvents.action, filter.action)
      : ilike(auditEvents.action, `${escapeLike(filter.action)}.%`);
    conditions.push(byAction);
  }
  if (filter.actorUserId) conditions.push(eq(auditEvents.actorUserId, filter.actorUserId));
  if (filter.subjectId) conditions.push(eq(auditEvents.subjectId, filter.subjectId));
  if (filter.from) conditions.push(gte(auditEvents.occurredAt, new Date(filter.from)));
  if (filter.to) conditions.push(lt(auditEvents.occurredAt, new Date(filter.to)));
  const where = and(...conditions);
  const rows = await db
    .select({ event: auditEvents, actor: users })
    .from(auditEvents)
    .leftJoin(users, eq(users.id, auditEvents.actorUserId))
    .where(where)
    .orderBy(desc(auditEvents.occurredAt), desc(auditEvents.id))
    .limit(filter.limit)
    .offset(filter.offset);
  const [totals] = await db.select({ total: count() }).from(auditEvents).where(where);
  return { rows, total: totals?.total ?? 0 };
}
