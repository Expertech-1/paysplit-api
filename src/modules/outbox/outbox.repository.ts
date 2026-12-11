import { and, asc, eq, inArray, lte, sql } from 'drizzle-orm';
import type { Database, Executor } from '../../db/client.js';
import { outboxMessages, type OutboxMessage } from '../../db/schema/index.js';

/** Queues work in the caller's transaction; `availableAt` delays it (default: now). */
export async function enqueueOutboxMessage(
  db: Executor,
  topic: string,
  payload: Record<string, unknown>,
  options: { availableAt?: Date } = {},
): Promise<void> {
  await db.insert(outboxMessages).values({ topic, payload, ...options });
}

/**
 * Claims due messages of the given topics by pushing their available_at out by a lease, in one short transaction.
 * SKIP LOCKED lets several workers run without claiming the same row; if a worker dies
 * mid-delivery, the message becomes due again when the lease ends.
 */
export async function claimDueOutboxMessages(
  db: Database,
  {
    topics,
    limit,
    now,
    leaseMs,
  }: { topics: readonly string[]; limit: number; now: Date; leaseMs: number },
): Promise<OutboxMessage[]> {
  if (topics.length === 0) return [];
  return db.transaction(async (tx) => {
    const due = await tx
      .select({ id: outboxMessages.id })
      .from(outboxMessages)
      .where(
        and(
          eq(outboxMessages.status, 'pending'),
          inArray(outboxMessages.topic, [...topics]),
          lte(outboxMessages.availableAt, now),
        ),
      )
      .orderBy(asc(outboxMessages.createdAt))
      .limit(limit)
      .for('update', { skipLocked: true });
    if (due.length === 0) return [];
    return tx
      .update(outboxMessages)
      .set({ availableAt: new Date(now.getTime() + leaseMs) })
      .where(
        inArray(
          outboxMessages.id,
          due.map((row) => row.id),
        ),
      )
      .returning();
  });
}

export async function markOutboxMessageSent(db: Executor, id: string, at: Date): Promise<void> {
  await db
    .update(outboxMessages)
    .set({
      status: 'sent',
      payload: null,
      processedAt: at,
      attempts: sql`${outboxMessages.attempts} + 1`,
      lastError: null,
    })
    .where(eq(outboxMessages.id, id));
}

export async function markOutboxMessageFailed(
  db: Executor,
  id: string,
  { error, retryAt }: { error: string; retryAt: Date | null },
): Promise<void> {
  await db
    .update(outboxMessages)
    .set({
      status: retryAt ? 'pending' : 'dead',
      availableAt: retryAt ?? sql`${outboxMessages.availableAt}`,
      attempts: sql`${outboxMessages.attempts} + 1`,
      lastError: error,
    })
    .where(eq(outboxMessages.id, id));
}
