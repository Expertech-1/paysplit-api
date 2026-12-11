import type { Database } from '../db/client.js';
import { withoutQueryParams } from '../db/errors.js';
import type { Logger } from '../lib/logger.js';
import {
  claimDueOutboxMessages,
  markOutboxMessageFailed,
  markOutboxMessageSent,
} from '../modules/outbox/outbox.repository.js';
import type { OutboxMessage } from '../db/schema/index.js';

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

/** How long a claimed message stays invisible to other polls while it is being delivered. */
const CLAIM_LEASE_MS = 5 * 60 * 1000;
const BASE_RETRY_DELAY_MS = 30_000;
const MAX_RETRY_DELAY_MS = 60 * 60 * 1000;

/** Exponential backoff: 30s, 1m, 2m, ... capped at one hour. */
export function retryDelayMs(attempt: number): number {
  return Math.min(BASE_RETRY_DELAY_MS * 2 ** (attempt - 1), MAX_RETRY_DELAY_MS);
}

/**
 * Polls the outbox and runs each message's handler. Only topics with a handler are claimed, so
 * work for a provider that is not configured waits in the outbox instead of failing. Delivery is at least once: handlers must be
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

  async function deliver(message: OutboxMessage): Promise<void> {
    const handler = handlers[message.topic];
    try {
      if (!handler) throw new Error(`No handler for outbox topic "${message.topic}"`);
      await handler(message.payload ?? {}, message.id);
    } catch (error) {
      const attempt = message.attempts + 1;
      const giveUp = attempt >= maxAttempts;
      await markOutboxMessageFailed(db, message.id, {
        error: error instanceof Error ? error.message : String(error),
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
      return;
    }
    await markOutboxMessageSent(db, message.id, now());
  }

  // Handlers run outside any transaction, so a slow provider never holds row locks and each
  // message's outcome is saved on its own.
  async function runOnce(): Promise<number> {
    const messages = await claimDueOutboxMessages(db, {
      topics: Object.keys(handlers),
      limit: batchSize,
      now: now(),
      leaseMs: CLAIM_LEASE_MS,
    });
    for (const message of messages) await deliver(message);
    return messages.length;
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
