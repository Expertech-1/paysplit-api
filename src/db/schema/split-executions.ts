import { sql } from 'drizzle-orm';
import {
  bigint,
  check,
  index,
  integer,
  pgEnum,
  pgTable,
  text,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { beneficiaries } from './beneficiaries.js';
import { createdAt, id, timestampTz } from './columns.js';
import { ledgerTransactions } from './ledger.js';
import { salaryReceipts } from './payments.js';
import {
  currency,
  splitDestinationType,
  splitMethod,
  splitRules,
  updatedAt,
} from './split-rules.js';
import { users } from './users.js';
import { wallets } from './wallets.js';

export const splitTrigger = pgEnum('split_trigger', ['automatic', 'manual', 'admin_test']);
export const splitExecutionStatus = pgEnum('split_execution_status', [
  'pending',
  'successful',
  'partially_completed',
  'failed',
]);

/**
 * One run of a user's active rules (FR-18). The partial unique index allows one automatic run
 * per user and pay cycle; a manual run is unique per client idempotency key. An admin_test run
 * splits one admin test pay-in (FR-32). A pay-in is split by at most one run.
 */
export const splitExecutions = pgTable(
  'split_executions',
  {
    id: id(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    trigger: splitTrigger('trigger').notNull(),
    // Africa/Lagos calendar month, YYYY-MM.
    payCycle: text('pay_cycle').notNull(),
    salaryReceiptId: uuid('salary_receipt_id').references(() => salaryReceipts.id, {
      onDelete: 'restrict',
    }),
    idempotencyKey: uuid('idempotency_key'),
    currency: currency(),
    // What percentage rules are taken from (FR-15) and the salary the run could use.
    baseMinor: bigint('base_minor', { mode: 'bigint' }).notNull(),
    availableMinor: bigint('available_minor', { mode: 'bigint' }).notNull(),
    status: splitExecutionStatus('status').notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    completedAt: timestampTz('completed_at'),
  },
  (table) => [
    index('split_executions_user_id_idx').on(table.userId, table.createdAt),
    uniqueIndex('split_executions_automatic_key')
      .on(table.userId, table.payCycle)
      .where(sql`${table.trigger} = 'automatic'`),
    uniqueIndex('split_executions_idempotency_key').on(table.userId, table.idempotencyKey),
    uniqueIndex('split_executions_salary_receipt_key').on(table.salaryReceiptId),
    // Compared as text: a value added to an enum cannot be used in the transaction that adds it.
    check(
      'split_executions_trigger_check',
      sql`(${table.trigger}::text in ('automatic', 'admin_test') and ${table.salaryReceiptId} is not null) or (${table.trigger}::text = 'manual' and ${table.idempotencyKey} is not null)`,
    ),
    check(
      'split_executions_amounts_check',
      sql`${table.availableMinor} > 0 and ${table.baseMinor} >= ${table.availableMinor}`,
    ),
    check('split_executions_pay_cycle_check', sql`${table.payCycle} ~ '^[0-9]{4}-[0-9]{2}$'`),
    check('split_executions_currency_check', sql`${table.currency} ~ '^[A-Z]{3}$'`),
  ],
);

export const splitAllocationStatus = pgEnum('split_allocation_status', [
  'pending',
  'successful',
  'failed',
  'skipped',
]);

/**
 * What one rule did in one execution (FR-19/20). The rule and its destination are copied in,
 * so history reads the same after either is edited or removed.
 */
export const splitAllocations = pgTable(
  'split_allocations',
  {
    id: id(),
    executionId: uuid('execution_id')
      .notNull()
      .references(() => splitExecutions.id, { onDelete: 'restrict' }),
    ruleId: uuid('rule_id')
      .notNull()
      .references(() => splitRules.id, { onDelete: 'restrict' }),
    ruleName: text('rule_name').notNull(),
    priority: integer('priority').notNull(),
    method: splitMethod('method').notNull(),
    basisPoints: integer('basis_points'),
    destinationType: splitDestinationType('destination_type').notNull(),
    walletId: uuid('wallet_id').references(() => wallets.id, { onDelete: 'restrict' }),
    beneficiaryId: uuid('beneficiary_id').references(() => beneficiaries.id, {
      onDelete: 'restrict',
    }),
    destinationName: text('destination_name').notNull(),
    currency: currency(),
    requestedMinor: bigint('requested_minor', { mode: 'bigint' }).notNull(),
    // Zero unless money moved (successful) or is on its way (pending).
    allocatedMinor: bigint('allocated_minor', { mode: 'bigint' }).notNull(),
    // The funds left when the rule's turn came; shown with a skip (FR-19).
    availableMinor: bigint('available_minor', { mode: 'bigint' }).notNull(),
    status: splitAllocationStatus('status').notNull(),
    skipReason: text('skip_reason'),
    ledgerTransactionId: uuid('ledger_transaction_id').references(() => ledgerTransactions.id, {
      onDelete: 'restrict',
    }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    uniqueIndex('split_allocations_execution_rule_key').on(table.executionId, table.ruleId),
    uniqueIndex('split_allocations_ledger_transaction_key').on(table.ledgerTransactionId),
    check(
      'split_allocations_amounts_check',
      sql`${table.requestedMinor} >= 0 and ${table.allocatedMinor} >= 0 and ${table.allocatedMinor} <= ${table.requestedMinor}`,
    ),
    check(
      'split_allocations_skip_check',
      sql`(${table.status} = 'skipped') = (${table.skipReason} is not null)`,
    ),
    check('split_allocations_currency_check', sql`${table.currency} ~ '^[A-Z]{3}$'`),
  ],
);

export const transferStatus = pgEnum('transfer_status', [
  'queued',
  'pending',
  'successful',
  'failed',
  'reversed',
]);

/**
 * A payout to a beneficiary's bank (FR-18). The row id is the provider reference, so a retried
 * request can never pay twice. Bank details are copied from the beneficiary at split time.
 */
export const transfers = pgTable(
  'transfers',
  {
    id: id(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    allocationId: uuid('allocation_id')
      .notNull()
      .references(() => splitAllocations.id, { onDelete: 'restrict' }),
    beneficiaryId: uuid('beneficiary_id')
      .notNull()
      .references(() => beneficiaries.id, { onDelete: 'restrict' }),
    provider: text('provider').notNull(),
    amountMinor: bigint('amount_minor', { mode: 'bigint' }).notNull(),
    currency: currency(),
    bankCode: text('bank_code').notNull(),
    bankName: text('bank_name').notNull(),
    accountNumber: text('account_number').notNull(),
    accountName: text('account_name').notNull(),
    narration: text('narration').notNull(),
    status: transferStatus('status').notNull().default('queued'),
    providerTransferCode: text('provider_transfer_code'),
    feeMinor: bigint('fee_minor', { mode: 'bigint' }),
    failureReason: text('failure_reason'),
    // Set before the first request to the provider: from then on its outcome is uncertain
    // until the provider is asked.
    initiatedAt: timestampTz('initiated_at'),
    completedAt: timestampTz('completed_at'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    uniqueIndex('transfers_allocation_key').on(table.allocationId),
    index('transfers_user_id_idx').on(table.userId, table.createdAt),
    index('transfers_beneficiary_id_idx').on(table.beneficiaryId, table.createdAt),
    check('transfers_amount_positive', sql`${table.amountMinor} > 0`),
    check('transfers_currency_check', sql`${table.currency} ~ '^[A-Z]{3}$'`),
  ],
);

export type SplitExecution = typeof splitExecutions.$inferSelect;
export type SplitTrigger = (typeof splitTrigger.enumValues)[number];
export type SplitExecutionStatus = (typeof splitExecutionStatus.enumValues)[number];
export type SplitAllocation = typeof splitAllocations.$inferSelect;
export type SplitAllocationStatus = (typeof splitAllocationStatus.enumValues)[number];
export type Transfer = typeof transfers.$inferSelect;
export type TransferStatus = (typeof transferStatus.enumValues)[number];

/**
 * Pay-ins a split has already taken into account (insert-only, like the receipts). The automatic
 * split of a pay-in claims its row first; Run Now claims every unclaimed pay-in whose money it
 * splits. A late automatic job whose pay-in is already claimed does nothing.
 */
export const salaryReceiptSplits = pgTable('salary_receipt_splits', {
  salaryReceiptId: uuid('salary_receipt_id')
    .primaryKey()
    .references(() => salaryReceipts.id, { onDelete: 'restrict' }),
  userId: uuid('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'restrict' }),
  createdAt: createdAt(),
});
