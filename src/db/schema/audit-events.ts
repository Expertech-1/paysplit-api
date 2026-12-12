import { index, jsonb, pgTable, text, uuid } from 'drizzle-orm/pg-core';
import { id, timestampTz } from './columns.js';

/**
 * Insert-only (a trigger rejects UPDATE and DELETE). No foreign key on the actor, so the trail
 * survives any change to the users table.
 */
export const auditEvents = pgTable(
  'audit_events',
  {
    id: id(),
    occurredAt: timestampTz('occurred_at').notNull().defaultNow(),
    actorUserId: uuid('actor_user_id'),
    action: text('action').notNull(),
    subjectType: text('subject_type'),
    subjectId: text('subject_id'),
    ip: text('ip'),
    userAgent: text('user_agent'),
    metadata: jsonb('metadata').$type<Record<string, unknown>>().notNull().default({}),
  },
  (table) => [
    index('audit_events_actor_idx').on(table.actorUserId, table.occurredAt),
    index('audit_events_action_idx').on(table.action, table.occurredAt),
  ],
);

export type AuditEventRecord = typeof auditEvents.$inferSelect;
