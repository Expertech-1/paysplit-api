import { and, desc, eq, isNull } from 'drizzle-orm';
import type { Executor } from '../../db/client.js';
import { beneficiaries, type Beneficiary } from '../../db/schema/index.js';

export type BeneficiaryFields = Pick<
  Beneficiary,
  'name' | 'category' | 'bankCode' | 'bankName' | 'accountNumber' | 'accountName' | 'narration'
>;

/** Only the owner's beneficiaries that are not removed. */
const owned = (userId: string, id: string) =>
  and(eq(beneficiaries.id, id), eq(beneficiaries.userId, userId), isNull(beneficiaries.deletedAt));

export async function listBeneficiaries(db: Executor, userId: string): Promise<Beneficiary[]> {
  return db
    .select()
    .from(beneficiaries)
    .where(and(eq(beneficiaries.userId, userId), isNull(beneficiaries.deletedAt)))
    .orderBy(desc(beneficiaries.createdAt));
}

export async function findBeneficiary(
  db: Executor,
  userId: string,
  id: string,
): Promise<Beneficiary | undefined> {
  const [row] = await db.select().from(beneficiaries).where(owned(userId, id)).limit(1);
  return row;
}

/** Locks the beneficiary so it cannot be removed while a rule or split points at it. */
export async function findBeneficiaryForUpdate(
  db: Executor,
  userId: string,
  id: string,
): Promise<Beneficiary | undefined> {
  const [row] = await db
    .select()
    .from(beneficiaries)
    .where(owned(userId, id))
    .limit(1)
    .for('update');
  return row;
}

/** Undefined when the user already has this bank account saved. */
export async function insertBeneficiary(
  db: Executor,
  row: BeneficiaryFields & { userId: string },
): Promise<Beneficiary | undefined> {
  const [inserted] = await db.insert(beneficiaries).values(row).onConflictDoNothing().returning();
  return inserted;
}

/**
 * Undefined when it does not exist for this user. A change that duplicates another saved
 * account fails on beneficiaries_user_account_key.
 */
export async function updateBeneficiary(
  db: Executor,
  userId: string,
  id: string,
  changes: Partial<BeneficiaryFields>,
): Promise<Beneficiary | undefined> {
  const [updated] = await db
    .update(beneficiaries)
    .set(changes)
    .where(owned(userId, id))
    .returning();
  return updated;
}

export async function softDeleteBeneficiary(
  db: Executor,
  userId: string,
  id: string,
  at: Date,
): Promise<boolean> {
  const deleted = await db
    .update(beneficiaries)
    .set({ deletedAt: at })
    .where(owned(userId, id))
    .returning({ id: beneficiaries.id });
  return deleted.length > 0;
}
