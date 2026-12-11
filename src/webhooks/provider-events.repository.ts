import { eq, sql } from 'drizzle-orm';
import type { Executor } from '../db/client.js';
import { providerEvents, type ProviderEvent } from '../db/schema/index.js';

/**
 * Stores a webhook, or counts a redelivery of one already stored. Returns the stored row's id
 * and status.
 */
export async function upsertProviderEvent(
  db: Executor,
  event: Pick<ProviderEvent, 'provider' | 'eventKey' | 'eventType' | 'payload'>,
): Promise<Pick<ProviderEvent, 'id' | 'status'>> {
  const [row] = await db
    .insert(providerEvents)
    .values(event)
    .onConflictDoUpdate({
      target: [providerEvents.provider, providerEvents.eventKey],
      set: { deliveries: sql`${providerEvents.deliveries} + 1` },
    })
    .returning({ id: providerEvents.id, status: providerEvents.status });
  if (!row) throw new Error('Provider event upsert returned no row');
  return row;
}

export async function findProviderEvent(
  db: Executor,
  id: string,
): Promise<ProviderEvent | undefined> {
  const [row] = await db.select().from(providerEvents).where(eq(providerEvents.id, id)).limit(1);
  return row;
}

/** Records the outcome and drops the payload, which holds personal data. */
export async function markProviderEventHandled(
  db: Executor,
  id: string,
  { status, outcome, at }: { status: 'processed' | 'ignored'; outcome: string; at: Date },
): Promise<void> {
  await db
    .update(providerEvents)
    .set({ status, outcome, processedAt: at, payload: null })
    .where(eq(providerEvents.id, id));
}
