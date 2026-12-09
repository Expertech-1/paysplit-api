import { and, asc, eq, lte, sql } from 'drizzle-orm';
import type { Executor } from '../../db/client.js';
import { outboxMessages, type OutboxMessage } from '../../db/schema/index.js';

export async function enqueueOutboxMessage(
  db: Executor,
  topic: string,
  payload: Record<string, unknown>,
): Promise<void> {
  await db.insert(outboxMessages).values({ topic, payload });
}

/** Claims due messages; SKIP LOCKED lets several workers run without sending one twice. */
export async function claimDueOutboxMessages(
  db: Executor,
  { limit, now }: { limit: number; now: Date },
): Promise<OutboxMessage[]> {
  return db
    .select()
    .from(outboxMessages)
    .where(and(eq(outboxMessages.status, 'pending'), lte(outboxMessages.availableAt, now)))
    .orderBy(asc(outboxMessages.createdAt))
    .limit(limit)
    .for('update', { skipLocked: true });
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
