import { eq } from 'drizzle-orm';
import type { Executor } from '../../db/client.js';
import { kycVerifications, type KycVerification } from '../../db/schema/index.js';

export type KycChanges = Partial<
  Omit<KycVerification, 'userId' | 'country' | 'provider' | 'createdAt' | 'updatedAt'>
>;

export async function findKycVerification(
  db: Executor,
  userId: string,
): Promise<KycVerification | undefined> {
  const [row] = await db
    .select()
    .from(kycVerifications)
    .where(eq(kycVerifications.userId, userId))
    .limit(1);
  return row;
}

export async function findKycVerificationForUpdate(
  db: Executor,
  userId: string,
): Promise<KycVerification | undefined> {
  const [row] = await db
    .select()
    .from(kycVerifications)
    .where(eq(kycVerifications.userId, userId))
    .limit(1)
    .for('update');
  return row;
}

export async function insertKycVerification(
  db: Executor,
  row: Pick<KycVerification, 'userId' | 'country' | 'provider' | 'status'> & KycChanges,
): Promise<KycVerification> {
  const [inserted] = await db.insert(kycVerifications).values(row).returning();
  if (!inserted) throw new Error('KYC verification was not inserted');
  return inserted;
}

export async function updateKycVerification(
  db: Executor,
  userId: string,
  changes: KycChanges,
): Promise<KycVerification> {
  const [updated] = await db
    .update(kycVerifications)
    .set(changes)
    .where(eq(kycVerifications.userId, userId))
    .returning();
  if (!updated) throw new Error('KYC verification was not updated');
  return updated;
}
