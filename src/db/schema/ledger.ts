import { sql } from 'drizzle-orm';
import {
  bigint,
  char,
  check,
  index,
  pgEnum,
  pgTable,
  text,
  uniqueIndex,
  uuid,
  type AnyPgColumn,
} from 'drizzle-orm/pg-core';
import { createdAt, id } from './columns.js';
import { users } from './users.js';

const currency = () => char('currency', { length: 3 }).notNull();

export const ledgerAccountKind = pgEnum('ledger_account_kind', [
  'salary',
  'wallet',
  'beneficiary_clearing',
  'provider_settlement',
  'fees',
]);

export const ledgerTransactionKind = pgEnum('ledger_transaction_kind', [
  'salary_receipt',
  'wallet_allocation',
  'wallet_withdrawal',
  'beneficiary_transfer',
  'reversal',
]);

/** User accounts have a user_id; platform accounts (settlement, fees) do not. */
export const ledgerAccounts = pgTable(
  'ledger_accounts',
  {
    id: id(),
    userId: uuid('user_id').references(() => users.id, { onDelete: 'restrict' }),
    kind: ledgerAccountKind('kind').notNull(),
    currency: currency(),
    createdAt: createdAt(),
  },
  (table) => [
    index('ledger_accounts_user_id_idx').on(table.userId),
    // One salary account per user and currency; one of each platform account per currency.
    uniqueIndex('ledger_accounts_user_salary_key')
      .on(table.userId, table.currency)
      .where(sql`${table.kind} = 'salary'`),
    uniqueIndex('ledger_accounts_platform_key')
      .on(table.kind, table.currency)
      .where(sql`${table.userId} is null`),
    check('ledger_accounts_currency_check', sql`${table.currency} ~ '^[A-Z]{3}$'`),
  ],
);

/** Immutable. A reversal is a new transaction that points at the one it reverses. */
export const ledgerTransactions = pgTable(
  'ledger_transactions',
  {
    id: id(),
    reference: text('reference').notNull(),
    kind: ledgerTransactionKind('kind').notNull(),
    currency: currency(),
    reversesTransactionId: uuid('reverses_transaction_id').references(
      (): AnyPgColumn => ledgerTransactions.id,
      { onDelete: 'restrict' },
    ),
    description: text('description'),
    createdAt: createdAt(),
  },
  (table) => [
    uniqueIndex('ledger_transactions_reference_key').on(table.reference),
    uniqueIndex('ledger_transactions_reverses_key').on(table.reversesTransactionId),
    check('ledger_transactions_currency_check', sql`${table.currency} ~ '^[A-Z]{3}$'`),
  ],
);

/**
 * Signed amounts in minor units: positive is a debit, negative is a credit. The entries of a
 * transaction sum to zero (deferred trigger). Insert-only (trigger).
 */
export const ledgerEntries = pgTable(
  'ledger_entries',
  {
    id: id(),
    transactionId: uuid('transaction_id')
      .notNull()
      .references(() => ledgerTransactions.id, { onDelete: 'restrict' }),
    accountId: uuid('account_id')
      .notNull()
      .references(() => ledgerAccounts.id, { onDelete: 'restrict' }),
    amountMinor: bigint('amount_minor', { mode: 'bigint' }).notNull(),
    currency: currency(),
    createdAt: createdAt(),
  },
  (table) => [
    index('ledger_entries_transaction_id_idx').on(table.transactionId),
    index('ledger_entries_account_id_idx').on(table.accountId),
    check('ledger_entries_amount_nonzero', sql`${table.amountMinor} <> 0`),
  ],
);

export type LedgerAccountKind = (typeof ledgerAccountKind.enumValues)[number];
export type LedgerTransactionKind = (typeof ledgerTransactionKind.enumValues)[number];
