import { z } from 'zod';
import type { Executor } from '../../db/client.js';
import type { EmailMessage, EmailProvider } from '../../ports/email-provider.js';
import { enqueueOutboxMessage } from '../outbox/outbox.repository.js';

export const EMAIL_SEND_TOPIC = 'email.send';

export const emailMessageSchema = z.object({
  to: z.email(),
  subject: z.string().min(1),
  text: z.string().min(1),
});

/** Queues an email in the caller's transaction; the outbox worker delivers it. */
export function enqueueEmail(db: Executor, message: EmailMessage): Promise<void> {
  return enqueueOutboxMessage(db, EMAIL_SEND_TOPIC, { ...message });
}

/** Outbox handler that delivers queued emails, keyed by message id so retries send once. */
export function createEmailOutboxHandler(provider: EmailProvider) {
  return (payload: Record<string, unknown>, messageId: string) =>
    provider.send(emailMessageSchema.parse(payload), `outbox-${messageId}`);
}
