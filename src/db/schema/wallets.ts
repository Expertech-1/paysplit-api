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
} from 'drizzle-orm/pg-core';
import { createdAt, id, timestampTz } from './columns.js';
import { ledgerAccounts } from './ledger.js';
import { users } from './users.js';

export const walletCategory = pgEnum('wallet_category', [
  'savings',
  'emergency',
  'rent',
  'education',
  'travel',
  'business',
  'other',
]);

/**
 * Purpose-based pots inside PaySplit (FR-09). The balance is never stored: it is the sum of the
 * wallet's ledger account. Removing one sets deleted_at, so its history stays readable.
 */
export const wallets = pgTable(
  'wallets',
  {
    id: id(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    name: text('name').notNull(),
    category: walletCategory('category').notNull(),
    currency: char('currency', { length: 3 }).notNull(),
    // Informational only (FR-10): it never locks funds or changes a split.
    targetMinor: bigint('target_minor', { mode: 'bigint' }),
    ledgerAccountId: uuid('ledger_account_id')
      .notNull()
      .references(() => ledgerAccounts.id, { onDelete: 'restrict' }),
    createdAt: createdAt(),
    updatedAt: timestampTz('updated_at')
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
    deletedAt: timestampTz('deleted_at'),
  },
  (table) => [
    index('wallets_user_id_idx').on(table.userId, table.createdAt),
    uniqueIndex('wallets_ledger_account_key').on(table.ledgerAccountId),
    check('wallets_target_positive', sql`${table.targetMinor} is null or ${table.targetMinor} > 0`),
    check('wallets_currency_check', sql`${table.currency} ~ '^[A-Z]{3}$'`),
  ],
);

export type Wallet = typeof wallets.$inferSelect;
export type WalletCategory = (typeof walletCategory.enumValues)[number];
