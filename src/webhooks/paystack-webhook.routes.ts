import express, { Router, type RequestHandler } from 'express';
import type { Database } from '../db/client.js';
import { AppError } from '../lib/errors.js';
import type { Logger } from '../lib/logger.js';
import { InvalidWebhookSignatureError, type PaymentProvider } from '../ports/payment-provider.js';
import { enqueueProviderEvent } from './provider-event-processor.js';
import { upsertProviderEvent } from './provider-events.repository.js';

export const PAYSTACK_WEBHOOK_PATH = '/webhooks/paystack';

// The signature covers the exact bytes, so this route reads the raw body (app.ts skips the
// JSON parser for it).
const rawBody = express.raw({ type: () => true, limit: '100kb' });

/**
 * Verify the signature on the raw body, store the event (a redelivery is counted, not stored
 * twice), queue its processing in the same transaction, and answer 200 at once.
 */
export function createPaystackWebhookRouter(deps: {
  db: Database;
  provider: PaymentProvider | undefined;
  logger: Logger;
  rateLimit: RequestHandler;
}): Router {
  const { db, provider, logger, rateLimit } = deps;
  const router = Router();

  router.post(PAYSTACK_WEBHOOK_PATH, rateLimit, rawBody, async (req, res) => {
    if (!provider) {
      throw new AppError('PAYMENTS_UNAVAILABLE', 503, 'Payments are not configured.');
    }
    const body: unknown = req.body;
    if (!Buffer.isBuffer(body)) throw new AppError('BAD_REQUEST', 400, 'Expected a body.');

    let webhook;
    try {
      webhook = provider.verifyWebhook(body, {
        'paystack-signature': req.get('paystack-signature'),
        'x-paystack-signature': req.get('x-paystack-signature'),
      });
    } catch (error) {
      if (!(error instanceof InvalidWebhookSignatureError)) throw error;
      logger.warn({ ip: req.clientIp }, 'Rejected a Paystack webhook with a bad signature');
      throw new AppError('UNAUTHENTICATED', 401, 'Invalid signature.');
    }

    await db.transaction(async (tx) => {
      const stored = await upsertProviderEvent(tx, {
        provider: provider.name,
        eventKey: webhook.eventKey,
        eventType: webhook.eventType,
        payload: webhook.payload,
      });
      // Requeue a redelivery still unhandled too: its first job may have given up.
      if (stored.status === 'received') await enqueueProviderEvent(tx, stored.id);
    });
    res.sendStatus(200);
  });

  return router;
}
