import { and, desc, eq, isNull } from 'drizzle-orm';
import type { Executor } from '../../db/client.js';
import { wallets, type Wallet } from '../../db/schema/index.js';

export type WalletFields = Pick<Wallet, 'name' | 'category' | 'targetMinor'>;

/** Only the owner's wallets that are not removed. */
const owned = (userId: string, id: string) =>
  and(eq(wallets.id, id), eq(wallets.userId, userId), isNull(wallets.deletedAt));

export async function listWallets(db: Executor, userId: string): Promise<Wallet[]> {
  return db
    .select()
    .from(wallets)
    .where(and(eq(wallets.userId, userId), isNull(wallets.deletedAt)))
    .orderBy(desc(wallets.createdAt));
}

export async function findWallet(
  db: Executor,
  userId: string,
  id: string,
): Promise<Wallet | undefined> {
  const [row] = await db.select().from(wallets).where(owned(userId, id)).limit(1);
  return row;
}

/** Locks the wallet so its balance cannot change while it is being removed. */
export async function findWalletForUpdate(
  db: Executor,
  userId: string,
  id: string,
): Promise<Wallet | undefined> {
  const [row] = await db.select().from(wallets).where(owned(userId, id)).limit(1).for('update');
  return row;
}

export async function insertWallet(
  db: Executor,
  row: WalletFields & Pick<Wallet, 'userId' | 'currency' | 'ledgerAccountId'>,
): Promise<Wallet> {
  const [inserted] = await db.insert(wallets).values(row).returning();
  if (!inserted) throw new Error('Wallet insert returned no row');
  return inserted;
}

/** Undefined when it does not exist for this user. */
export async function updateWallet(
  db: Executor,
  userId: string,
  id: string,
  changes: Partial<WalletFields>,
): Promise<Wallet | undefined> {
  const [updated] = await db.update(wallets).set(changes).where(owned(userId, id)).returning();
  return updated;
}

export async function softDeleteWallet(
  db: Executor,
  userId: string,
  id: string,
  at: Date,
): Promise<void> {
  await db.update(wallets).set({ deletedAt: at }).where(owned(userId, id));
}
