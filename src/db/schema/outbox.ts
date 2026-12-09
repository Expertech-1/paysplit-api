import { index, integer, jsonb, pgEnum, pgTable, text } from 'drizzle-orm/pg-core';
import { createdAt, id, timestampTz } from './columns.js';

export const outboxStatus = pgEnum('outbox_status', ['pending', 'sent', 'dead']);

/**
 * Outside work (emails now, transfers later) is written here in the same transaction as the
 * change that caused it, then delivered by the outbox worker with retries.
 */
export const outboxMessages = pgTable(
  'outbox_messages',
  {
    id: id(),
    topic: text('topic').notNull(),
    // Cleared once delivered: email payloads can hold single-use links.
    payload: jsonb('payload').$type<Record<string, unknown>>(),
    status: outboxStatus('status').notNull().default('pending'),
    attempts: integer('attempts').notNull().default(0),
    availableAt: timestampTz('available_at').notNull().defaultNow(),
    lastError: text('last_error'),
    processedAt: timestampTz('processed_at'),
    createdAt: createdAt(),
  },
  (table) => [index('outbox_messages_pending_idx').on(table.status, table.availableAt)],
);

export type OutboxMessage = typeof outboxMessages.$inferSelect;
