import { and, desc, eq, inArray } from 'drizzle-orm';
import type { Executor } from '../../db/client.js';
import {
  salaryAccounts,
  salaryReceipts,
  type SalaryAccount,
  type SalaryReceipt,
} from '../../db/schema/index.js';

export type SalaryAccountChanges = Partial<
  Omit<SalaryAccount, 'userId' | 'currency' | 'ledgerAccountId' | 'createdAt'>
>;

export async function findSalaryAccount(
  db: Executor,
  userId: string,
): Promise<SalaryAccount | undefined> {
  const [row] = await db
    .select()
    .from(salaryAccounts)
    .where(eq(salaryAccounts.userId, userId))
    .limit(1);
  return row;
}

/** The provider's references for every active salary account it holds. */
export async function listActiveCustomerReferences(
  db: Executor,
  provider: string,
): Promise<string[]> {
  const rows = await db
    .select({ customerReference: salaryAccounts.customerReference })
    .from(salaryAccounts)
    .where(and(eq(salaryAccounts.provider, provider), eq(salaryAccounts.status, 'active')));
  return rows.flatMap((row) => (row.customerReference ? [row.customerReference] : []));
}

export async function findSalaryAccountForUpdate(
  db: Executor,
  userId: string,
): Promise<SalaryAccount | undefined> {
  const [row] = await db
    .select()
    .from(salaryAccounts)
    .where(eq(salaryAccounts.userId, userId))
    .limit(1)
    .for('update');
  return row;
}

export async function findSalaryAccountByCustomerForUpdate(
  db: Executor,
  provider: string,
  customerReference: string,
): Promise<SalaryAccount | undefined> {
  const [row] = await db
    .select()
    .from(salaryAccounts)
    .where(
      and(
        eq(salaryAccounts.provider, provider),
        eq(salaryAccounts.customerReference, customerReference),
      ),
    )
    .limit(1)
    .for('update');
  return row;
}

export async function insertSalaryAccount(
  db: Executor,
  row: Pick<
    SalaryAccount,
    'userId' | 'provider' | 'currency' | 'ledgerAccountId' | 'status' | 'customerReference'
  >,
): Promise<SalaryAccount> {
  const [inserted] = await db.insert(salaryAccounts).values(row).returning();
  if (!inserted) throw new Error('Salary account was not inserted');
  return inserted;
}

export async function updateSalaryAccount(
  db: Executor,
  userId: string,
  changes: SalaryAccountChanges,
): Promise<SalaryAccount> {
  const [updated] = await db
    .update(salaryAccounts)
    .set(changes)
    .where(eq(salaryAccounts.userId, userId))
    .returning();
  if (!updated) throw new Error('Salary account was not updated');
  return updated;
}

export async function findSalaryReceipt(
  db: Executor,
  provider: string,
  providerReference: string,
): Promise<SalaryReceipt | undefined> {
  const [row] = await db
    .select()
    .from(salaryReceipts)
    .where(
      and(
        eq(salaryReceipts.provider, provider),
        eq(salaryReceipts.providerReference, providerReference),
      ),
    )
    .limit(1);
  return row;
}

export async function insertSalaryReceipt(
  db: Executor,
  row: Omit<SalaryReceipt, 'id' | 'createdAt'>,
): Promise<SalaryReceipt> {
  const [inserted] = await db.insert(salaryReceipts).values(row).returning();
  if (!inserted) throw new Error('Salary receipt was not inserted');
  return inserted;
}

export async function listSalaryReceipts(
  db: Executor,
  userId: string,
  limit: number,
): Promise<SalaryReceipt[]> {
  return db
    .select()
    .from(salaryReceipts)
    .where(eq(salaryReceipts.userId, userId))
    .orderBy(desc(salaryReceipts.paidAt))
    .limit(limit);
}

export async function findSalaryReceiptById(
  db: Executor,
  id: string,
): Promise<SalaryReceipt | undefined> {
  const [row] = await db.select().from(salaryReceipts).where(eq(salaryReceipts.id, id)).limit(1);
  return row;
}

export async function findSalaryReceiptsByIds(
  db: Executor,
  ids: readonly string[],
): Promise<SalaryReceipt[]> {
  if (ids.length === 0) return [];
  return db
    .select()
    .from(salaryReceipts)
    .where(inArray(salaryReceipts.id, [...ids]));
}
