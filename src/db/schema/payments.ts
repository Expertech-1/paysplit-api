import { sql } from 'drizzle-orm';
import {
  bigint,
  char,
  check,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  text,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { createdAt, id, timestampTz } from './columns.js';
import { ledgerAccounts, ledgerTransactions } from './ledger.js';
import { users } from './users.js';

export const salaryAccountStatus = pgEnum('salary_account_status', ['pending', 'active', 'failed']);

/**
 * The user's dedicated virtual account (FR-07): one per user, opened at the payment provider
 * once KYC is approved. Its ledger account holds the salary received and not yet split.
 */
export const salaryAccounts = pgTable(
  'salary_accounts',
  {
    userId: uuid('user_id')
      .primaryKey()
      .references(() => users.id, { onDelete: 'restrict' }),
    provider: text('provider').notNull(),
    status: salaryAccountStatus('status').notNull(),
    currency: char('currency', { length: 3 }).notNull(),
    ledgerAccountId: uuid('ledger_account_id')
      .notNull()
      .references(() => ledgerAccounts.id, { onDelete: 'restrict' }),
    customerReference: text('customer_reference'),
    providerAccountId: text('provider_account_id'),
    accountNumber: text('account_number'),
    accountName: text('account_name'),
    bankName: text('bank_name'),
    // The provider's words, for support; users see a generic message.
    failureReason: text('failure_reason'),
    activatedAt: timestampTz('activated_at'),
    createdAt: createdAt(),
    updatedAt: timestampTz('updated_at')
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (table) => [
    uniqueIndex('salary_accounts_customer_key').on(table.provider, table.customerReference),
    uniqueIndex('salary_accounts_account_number_key').on(table.provider, table.accountNumber),
    check('salary_accounts_currency_check', sql`${table.currency} ~ '^[A-Z]{3}$'`),
    check(
      'salary_accounts_active_check',
      sql`${table.status} <> 'active' or (${table.accountNumber} is not null and ${table.accountName} is not null and ${table.bankName} is not null and ${table.activatedAt} is not null)`,
    ),
  ],
);

/**
 * Where a pay-in came from: a bank transfer into the collection account, or an admin's test
 * pay-in (FR-32), which is never shown as a real salary payment.
 */
export const salaryReceiptOrigin = pgEnum('salary_receipt_origin', [
  'collection_account',
  'admin_test',
]);

/**
 * Money received into a salary account, one row per provider payment. The unique provider
 * reference makes a repeated webhook a no-op; the ledger transaction credits the salary account.
 */
export const salaryReceipts = pgTable(
  'salary_receipts',
  {
    id: id(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    provider: text('provider').notNull(),
    providerReference: text('provider_reference').notNull(),
    amountMinor: bigint('amount_minor', { mode: 'bigint' }).notNull(),
    feeMinor: bigint('fee_minor', { mode: 'bigint' }).notNull(),
    currency: char('currency', { length: 3 }).notNull(),
    senderName: text('sender_name'),
    senderBank: text('sender_bank'),
    narration: text('narration'),
    paidAt: timestampTz('paid_at').notNull(),
    origin: salaryReceiptOrigin('origin').notNull().default('collection_account'),
    ledgerTransactionId: uuid('ledger_transaction_id')
      .notNull()
      .references(() => ledgerTransactions.id, { onDelete: 'restrict' }),
    createdAt: createdAt(),
  },
  (table) => [
    uniqueIndex('salary_receipts_provider_reference_key').on(
      table.provider,
      table.providerReference,
    ),
    index('salary_receipts_user_paid_at_idx').on(table.userId, table.paidAt),
    uniqueIndex('salary_receipts_ledger_transaction_key').on(table.ledgerTransactionId),
    check('salary_receipts_amount_positive', sql`${table.amountMinor} > 0`),
    check(
      'salary_receipts_fee_range',
      sql`${table.feeMinor} >= 0 and ${table.feeMinor} < ${table.amountMinor}`,
    ),
    check('salary_receipts_currency_check', sql`${table.currency} ~ '^[A-Z]{3}$'`),
  ],
);

export const providerEventStatus = pgEnum('provider_event_status', [
  'received',
  'processed',
  'ignored',
]);

/**
 * Every signed webhook, stored before it is acknowledged. The unique event key turns a
 * redelivery into a no-op. The payload (which holds personal data) is cleared once handled.
 */
export const providerEvents = pgTable(
  'provider_events',
  {
    id: id(),
    provider: text('provider').notNull(),
    eventKey: text('event_key').notNull(),
    eventType: text('event_type').notNull(),
    payload: jsonb('payload').$type<Record<string, unknown>>(),
    status: providerEventStatus('status').notNull().default('received'),
    outcome: text('outcome'),
    deliveries: integer('deliveries').notNull().default(1),
    receivedAt: timestampTz('received_at').notNull().defaultNow(),
    processedAt: timestampTz('processed_at'),
  },
  (table) => [uniqueIndex('provider_events_event_key').on(table.provider, table.eventKey)],
);

export type SalaryAccount = typeof salaryAccounts.$inferSelect;
export type SalaryAccountStatus = (typeof salaryAccountStatus.enumValues)[number];
export type SalaryReceipt = typeof salaryReceipts.$inferSelect;
export type SalaryReceiptOrigin = (typeof salaryReceiptOrigin.enumValues)[number];
export type ProviderEvent = typeof providerEvents.$inferSelect;
