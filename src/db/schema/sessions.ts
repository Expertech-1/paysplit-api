import { index, pgEnum, pgTable, text, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { createdAt, id, timestampTz } from './columns.js';
import { users } from './users.js';

export const sessionRevokeReason = pgEnum('session_revoke_reason', [
  'logout',
  'logout_all',
  'refresh_token_reuse',
  'password_reset',
  'password_change',
]);

/**
 * One row per refresh token. Rows created by rotating the same login share a family_id, which
 * is also the `sid` claim in access tokens. Revoking a session revokes every row in its family.
 */
export const sessions = pgTable(
  'sessions',
  {
    id: id(),
    familyId: uuid('family_id').notNull(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    tokenHash: text('token_hash').notNull(),
    expiresAt: timestampTz('expires_at').notNull(),
    rotatedAt: timestampTz('rotated_at'),
    revokedAt: timestampTz('revoked_at'),
    revokedReason: sessionRevokeReason('revoked_reason'),
    ip: text('ip'),
    userAgent: text('user_agent'),
    createdAt: createdAt(),
  },
  (table) => [
    uniqueIndex('sessions_token_hash_key').on(table.tokenHash),
    index('sessions_family_id_idx').on(table.familyId),
    index('sessions_user_id_idx').on(table.userId),
  ],
);

export type Session = typeof sessions.$inferSelect;
export type SessionRevokeReason = (typeof sessionRevokeReason.enumValues)[number];
