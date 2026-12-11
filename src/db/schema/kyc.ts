import { sql } from 'drizzle-orm';
import { check, pgEnum, pgTable, text, uuid } from 'drizzle-orm/pg-core';
import { createdAt, timestampTz } from './columns.js';
import { users } from './users.js';

export const kycStatus = pgEnum('kyc_status', ['in_progress', 'action_required', 'approved']);
export const kycIdType = pgEnum('kyc_id_type', ['bvn', 'nin']);
export const kycFailure = pgEnum('kyc_failure', ['identity_not_verified', 'liveness_failed']);

/**
 * One row per user once they start KYC (no row means not started). Identity numbers are never
 * stored: only their type, last four digits and the provider's reference for the check.
 */
export const kycVerifications = pgTable(
  'kyc_verifications',
  {
    userId: uuid('user_id')
      .primaryKey()
      .references(() => users.id, { onDelete: 'cascade' }),
    country: text('country').notNull(),
    provider: text('provider').notNull(),
    status: kycStatus('status').notNull(),
    idType: kycIdType('id_type'),
    idLast4: text('id_last4'),
    identityReference: text('identity_reference'),
    identityVerifiedAt: timestampTz('identity_verified_at'),
    livenessReference: text('liveness_reference'),
    livenessVerifiedAt: timestampTz('liveness_verified_at'),
    lastFailure: kycFailure('last_failure'),
    approvedAt: timestampTz('approved_at'),
    createdAt: createdAt(),
    updatedAt: timestampTz('updated_at')
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (table) => [
    // A full identity number can never be saved by mistake.
    check('kyc_verifications_id_last4_check', sql`${table.idLast4} ~ '^[0-9]{4}$'`),
    check(
      'kyc_verifications_approved_check',
      sql`${table.status} <> 'approved' or (${table.identityVerifiedAt} is not null and ${table.livenessVerifiedAt} is not null and ${table.approvedAt} is not null)`,
    ),
  ],
);

export type KycVerification = typeof kycVerifications.$inferSelect;
export type KycStatus = (typeof kycStatus.enumValues)[number];
export type KycFailure = (typeof kycFailure.enumValues)[number];
