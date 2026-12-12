import { bigint, char, pgView, text, uuid } from 'drizzle-orm/pg-core';
import { timestampTz } from './columns.js';

export const transactionTypes = [
  'salary_received',
  'test_pay_in',
  'wallet_allocation',
  'wallet_withdrawal',
  'beneficiary_transfer',
  'reversal',
] as const;
export type TransactionType = (typeof transactionTypes)[number];

/** retrying: sent once without a clear answer; it is checked with the provider and sent again. */
export const transactionStatuses = [
  'pending',
  'retrying',
  'successful',
  'failed',
  'reversed',
] as const;
export type TransactionStatus = (typeof transactionStatuses)[number];

/**
 * Read model for transaction history (FR-22/23), defined in migration 0011: one row per ledger
 * transaction that moved money in one of the user's own accounts. Balances never come from here.
 */
export const userTransactions = pgView('user_transactions', {
  id: uuid('id').notNull(),
  userId: uuid('user_id').notNull(),
  type: text('type', { enum: transactionTypes }).notNull(),
  status: text('status', { enum: transactionStatuses }).notNull(),
  currency: char('currency', { length: 3 }).notNull(),
  description: text('description'),
  /** Everything the transaction moved. */
  amountMinor: bigint('amount_minor', { mode: 'bigint' }).notNull(),
  /** What it did to the user's own money: positive in, negative out, zero between their accounts. */
  netMinor: bigint('net_minor', { mode: 'bigint' }).notNull(),
  walletId: uuid('wallet_id'),
  beneficiaryId: uuid('beneficiary_id'),
  salaryReceiptId: uuid('salary_receipt_id'),
  allocationId: uuid('allocation_id'),
  transferId: uuid('transfer_id'),
  relatedTransactionId: uuid('related_transaction_id'),
  createdAt: timestampTz('created_at').notNull(),
}).existing();

export type UserTransaction = typeof userTransactions.$inferSelect;
