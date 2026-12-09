import type { Database } from '../db/client.js';
import { withoutQueryParams } from '../db/errors.js';
import type { Logger } from '../lib/logger.js';
import {
  claimDueOutboxMessages,
  markOutboxMessageFailed,
  markOutboxMessageSent,
} from '../modules/outbox/outbox.repository.js';

export type OutboxHandler = (payload: Record<string, unknown>, messageId: string) => Promise<void>;

export interface OutboxWorkerOptions {
  db: Database;
  logger: Logger;
  handlers: Record<string, OutboxHandler>;
  batchSize?: number;
  pollIntervalMs?: number;
  maxAttempts?: number;
  now?: () => Date;
}

export interface OutboxWorker {
  /** Delivers one batch of due messages and returns how many were attempted. */
  runOnce(): Promise<number>;
  start(): void;
  stop(): Promise<void>;
}

const BASE_RETRY_DELAY_MS = 30_000;
const MAX_RETRY_DELAY_MS = 60 * 60 * 1000;

/** Exponential backoff: 30s, 1m, 2m, ... capped at one hour. */
export function retryDelayMs(attempt: number): number {
  return Math.min(BASE_RETRY_DELAY_MS * 2 ** (attempt - 1), MAX_RETRY_DELAY_MS);
}

/**
 * Polls the outbox and runs each message's handler. Delivery is at least once: handlers must be
 * idempotent and receive the message id to use as their idempotency key.
 */
export function createOutboxWorker({
  db,
  logger,
  handlers,
  batchSize = 10,
  pollIntervalMs = 2_000,
  maxAttempts = 8,
  now = () => new Date(),
}: OutboxWorkerOptions): OutboxWorker {
  let timer: NodeJS.Timeout | undefined;
  let running: Promise<number> | undefined;
  let stopped = true;

  async function runOnce(): Promise<number> {
    return db.transaction(async (tx) => {
      const messages = await claimDueOutboxMessages(tx, { limit: batchSize, now: now() });
      for (const message of messages) {
        const handler = handlers[message.topic];
        try {
          if (!handler) throw new Error(`No handler for outbox topic "${message.topic}"`);
          await handler(message.payload ?? {}, message.id);
          await markOutboxMessageSent(tx, message.id, now());
        } catch (error) {
          const attempt = message.attempts + 1;
          const giveUp = attempt >= maxAttempts;
          const errorMessage = error instanceof Error ? error.message : String(error);
          await markOutboxMessageFailed(tx, message.id, {
            error: errorMessage,
            retryAt: giveUp ? null : new Date(now().getTime() + retryDelayMs(attempt)),
          });
          logger[giveUp ? 'error' : 'warn'](
            {
              outboxMessageId: message.id,
              topic: message.topic,
              attempt,
              err: withoutQueryParams(error),
            },
            giveUp ? 'Outbox message failed permanently' : 'Outbox message failed; will retry',
          );
        }
      }
      return messages.length;
    });
  }

  function schedule(): void {
    if (stopped) return;
    timer = setTimeout(() => {
      running = runOnce()
        .catch((error: unknown) => {
          logger.error({ err: withoutQueryParams(error) }, 'Outbox poll failed');
          return 0;
        })
        .finally(schedule);
    }, pollIntervalMs);
  }

  return {
    runOnce,
    start() {
      stopped = false;
      schedule();
    },
    async stop() {
      stopped = true;
      clearTimeout(timer);
      await running;
    },
  };
}
