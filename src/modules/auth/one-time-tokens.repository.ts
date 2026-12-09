import { and, eq, gt, isNull } from 'drizzle-orm';
import type { Executor } from '../../db/client.js';
import { oneTimeTokens, type OneTimeTokenPurpose } from '../../db/schema/index.js';

interface TokenKey {
  userId: string;
  purpose: OneTimeTokenPurpose;
}

/** Stores a new token and retires any earlier unused one, so only the latest link works. */
export async function replaceOneTimeToken(
  db: Executor,
  {
    userId,
    purpose,
    tokenHash,
    expiresAt,
    now,
  }: TokenKey & {
    tokenHash: string;
    expiresAt: Date;
    now: Date;
  },
): Promise<void> {
  await db
    .update(oneTimeTokens)
    .set({ consumedAt: now })
    .where(
      and(
        eq(oneTimeTokens.userId, userId),
        eq(oneTimeTokens.purpose, purpose),
        isNull(oneTimeTokens.consumedAt),
      ),
    );
  await db.insert(oneTimeTokens).values({ userId, purpose, tokenHash, expiresAt });
}

/**
 * Atomically marks a valid token as used and returns its user. A single UPDATE means two
 * concurrent uses cannot both succeed.
 */
export async function consumeOneTimeToken(
  db: Executor,
  { tokenHash, purpose, now }: { tokenHash: string; purpose: OneTimeTokenPurpose; now: Date },
): Promise<string | undefined> {
  const [row] = await db
    .update(oneTimeTokens)
    .set({ consumedAt: now })
    .where(
      and(
        eq(oneTimeTokens.tokenHash, tokenHash),
        eq(oneTimeTokens.purpose, purpose),
        isNull(oneTimeTokens.consumedAt),
        gt(oneTimeTokens.expiresAt, now),
      ),
    )
    .returning({ userId: oneTimeTokens.userId });
  return row?.userId;
}
