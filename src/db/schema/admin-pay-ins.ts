import { sql } from 'drizzle-orm';
import {
  bigint,
  check,
  index,
  pgEnum,
  pgTable,
  text,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { createdAt, id, timestampTz } from './columns.js';
import { salaryReceipts } from './payments.js';
import { currency, updatedAt } from './split-rules.js';
import { users } from './users.js';

export const adminPayInStatus = pgEnum('admin_pay_in_status', [
  'queued',
  'pending',
  'confirmed',
  'failed',
]);

/**
 * A test salary pay-in an admin starts for a user (FR-32). The row id is the provider reference,
 * so a retried request can never charge twice. `pending` means the provider took the charge and
 * its pay-in webhook has not arrived; only that webhook makes it `confirmed`.
 */
export const adminPayIns = pgTable(
  'admin_pay_ins',
  {
    id: id(),
    adminUserId: uuid('admin_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    idempotencyKey: uuid('idempotency_key').notNull(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    provider: text('provider').notNull(),
    amountMinor: bigint('amount_minor', { mode: 'bigint' }).notNull(),
    currency: currency(),
    status: adminPayInStatus('status').notNull().default('queued'),
    failureReason: text('failure_reason'),
    salaryReceiptId: uuid('salary_receipt_id').references(() => salaryReceipts.id, {
      onDelete: 'restrict',
    }),
    // Set before the first request to the provider: from then on, ask before charging again.
    submittedAt: timestampTz('submitted_at'),
    // The provider's sandbox checkout page that pays it, while it is pending.
    checkoutUrl: text('checkout_url'),
    confirmedAt: timestampTz('confirmed_at'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    uniqueIndex('admin_pay_ins_idempotency_key').on(table.adminUserId, table.idempotencyKey),
    uniqueIndex('admin_pay_ins_salary_receipt_key').on(table.salaryReceiptId),
    index('admin_pay_ins_created_at_idx').on(table.createdAt),
    index('admin_pay_ins_user_id_idx').on(table.userId, table.createdAt),
    check('admin_pay_ins_amount_positive', sql`${table.amountMinor} > 0`),
    check('admin_pay_ins_currency_check', sql`${table.currency} ~ '^[A-Z]{3}$'`),
    check(
      'admin_pay_ins_confirmed_check',
      sql`(${table.status} = 'confirmed') = (${table.salaryReceiptId} is not null and ${table.confirmedAt} is not null)`,
    ),
    check(
      'admin_pay_ins_failed_check',
      sql`(${table.status} = 'failed') = (${table.failureReason} is not null)`,
    ),
  ],
);

export type AdminPayIn = typeof adminPayIns.$inferSelect;
export type AdminPayInStatus = (typeof adminPayInStatus.enumValues)[number];
