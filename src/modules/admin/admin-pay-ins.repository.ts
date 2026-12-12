import { and, count, desc, eq, isNull, ne } from 'drizzle-orm';
import type { Executor } from '../../db/client.js';
import { adminPayIns, type AdminPayIn } from '../../db/schema/index.js';

export type AdminPayInChanges = Partial<
  Pick<
    AdminPayIn,
    'status' | 'failureReason' | 'submittedAt' | 'salaryReceiptId' | 'confirmedAt' | 'checkoutUrl'
  >
>;

export async function insertAdminPayIn(
  db: Executor,
  row: Pick<
    AdminPayIn,
    'adminUserId' | 'idempotencyKey' | 'userId' | 'provider' | 'amountMinor' | 'currency'
  >,
): Promise<AdminPayIn | undefined> {
  const [inserted] = await db
    .insert(adminPayIns)
    .values(row)
    .onConflictDoNothing({ target: [adminPayIns.adminUserId, adminPayIns.idempotencyKey] })
    .returning();
  return inserted;
}

export async function findAdminPayInByIdempotencyKey(
  db: Executor,
  adminUserId: string,
  idempotencyKey: string,
): Promise<AdminPayIn | undefined> {
  const [row] = await db
    .select()
    .from(adminPayIns)
    .where(
      and(eq(adminPayIns.adminUserId, adminUserId), eq(adminPayIns.idempotencyKey, idempotencyKey)),
    )
    .limit(1);
  return row;
}

export async function findAdminPayIn(db: Executor, id: string): Promise<AdminPayIn | undefined> {
  const [row] = await db.select().from(adminPayIns).where(eq(adminPayIns.id, id)).limit(1);
  return row;
}

export async function findAdminPayInForUpdate(
  db: Executor,
  id: string,
): Promise<AdminPayIn | undefined> {
  const [row] = await db
    .select()
    .from(adminPayIns)
    .where(eq(adminPayIns.id, id))
    .limit(1)
    .for('update');
  return row;
}

/** Changes a pay-in that is not confirmed yet; a confirmed one is final. */
export async function updateOpenAdminPayIn(
  db: Executor,
  id: string,
  changes: AdminPayInChanges,
): Promise<AdminPayIn | undefined> {
  const [updated] = await db
    .update(adminPayIns)
    .set(changes)
    .where(and(eq(adminPayIns.id, id), ne(adminPayIns.status, 'confirmed')))
    .returning();
  return updated;
}

export async function listAdminPayIns(
  db: Executor,
  filter: { userId?: string | undefined; limit: number; offset: number },
): Promise<{ rows: AdminPayIn[]; total: number }> {
  const where = filter.userId ? eq(adminPayIns.userId, filter.userId) : undefined;
  const rows = await db
    .select()
    .from(adminPayIns)
    .where(where)
    .orderBy(desc(adminPayIns.createdAt), desc(adminPayIns.id))
    .limit(filter.limit)
    .offset(filter.offset);
  const [totals] = await db.select({ total: count() }).from(adminPayIns).where(where);
  return { rows, total: totals?.total ?? 0 };
}

/** Marks a queued pay-in as sent. False when another delivery already did. */
export async function claimAdminPayInSubmission(db: Executor, id: string): Promise<boolean> {
  const claimed = await db
    .update(adminPayIns)
    .set({ submittedAt: new Date() })
    .where(
      and(
        eq(adminPayIns.id, id),
        eq(adminPayIns.status, 'queued'),
        isNull(adminPayIns.submittedAt),
      ),
    )
    .returning({ id: adminPayIns.id });
  return claimed.length > 0;
}
