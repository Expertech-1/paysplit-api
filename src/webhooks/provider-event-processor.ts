import { z } from 'zod';
import type { Database, Executor } from '../db/client.js';
import type { Logger } from '../lib/logger.js';
import type { SalaryAccountService } from '../modules/salary-accounts/salary-accounts.service.js';
import type { TransfersService } from '../modules/splits/transfers.service.js';
import { enqueueOutboxMessage } from '../modules/outbox/outbox.repository.js';
import type { PaymentEvent, PaymentProvider } from '../ports/payment-provider.js';
import { findProviderEvent, markProviderEventHandled } from './provider-events.repository.js';

/** Outbox topic: act on one stored webhook. Payload { eventId }. */
export const PROVIDER_EVENT_TOPIC = 'provider_event.process';

const payloadSchema = z.object({ eventId: z.uuid() });

export function enqueueProviderEvent(db: Executor, eventId: string): Promise<void> {
  return enqueueOutboxMessage(db, PROVIDER_EVENT_TOPIC, { eventId });
}

/**
 * Outbox handler for stored webhooks. At least once: a crash after the work but before the event
 * is marked handled replays it, and every action it takes is idempotent.
 */
export function createProviderEventHandler(deps: {
  db: Database;
  provider: PaymentProvider;
  salaryAccountService: Pick<SalaryAccountService, 'applyEvent'>;
  transfersService: Pick<TransfersService, 'apply'>;
  logger: Logger;
}) {
  const { db, provider, salaryAccountService, transfersService, logger } = deps;

  function act(event: Exclude<PaymentEvent, { type: 'ignored' }>): Promise<string> {
    return event.type === 'transfer.updated'
      ? transfersService.apply(event.transfer)
      : salaryAccountService.applyEvent(event);
  }

  return async (payload: Record<string, unknown>): Promise<void> => {
    const { eventId } = payloadSchema.parse(payload);
    const stored = await findProviderEvent(db, eventId);
    if (stored?.status !== 'received' || !stored.payload) return;

    const event = provider.toPaymentEvent({
      eventType: stored.eventType,
      payload: stored.payload,
    });
    const handled =
      event.type === 'ignored'
        ? { status: 'ignored' as const, outcome: event.reason }
        : { status: 'processed' as const, outcome: await act(event) };
    await markProviderEventHandled(db, eventId, { ...handled, at: new Date() });
    logger.info(
      { providerEventId: eventId, eventType: stored.eventType, ...handled },
      'Provider event handled',
    );
  };
}
