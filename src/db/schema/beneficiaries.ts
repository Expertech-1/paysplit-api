import { sql } from 'drizzle-orm';
import { check, index, pgEnum, pgTable, text, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { createdAt, id, timestampTz } from './columns.js';
import { users } from './users.js';

export const beneficiaryCategory = pgEnum('beneficiary_category', [
  'family',
  'personal',
  'rent',
  'utilities',
  'education',
  'bills',
  'other',
]);

/**
 * External bank accounts a user pays (FR-12). The account name comes from the bank's lookup,
 * never from the user. Removing one sets deleted_at, so transfers to it keep their history.
 */
export const beneficiaries = pgTable(
  'beneficiaries',
  {
    id: id(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    name: text('name').notNull(),
    category: beneficiaryCategory('category').notNull(),
    bankCode: text('bank_code').notNull(),
    bankName: text('bank_name').notNull(),
    accountNumber: text('account_number').notNull(),
    accountName: text('account_name').notNull(),
    narration: text('narration'),
    createdAt: createdAt(),
    updatedAt: timestampTz('updated_at')
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
    deletedAt: timestampTz('deleted_at'),
  },
  (table) => [
    index('beneficiaries_user_id_idx').on(table.userId, table.createdAt),
    // The same account saved twice by one user would be paid twice by mistake.
    uniqueIndex('beneficiaries_user_account_key')
      .on(table.userId, table.bankCode, table.accountNumber)
      .where(sql`${table.deletedAt} is null`),
    check('beneficiaries_account_number_check', sql`${table.accountNumber} ~ '^[0-9]{10}$'`),
  ],
);

export type Beneficiary = typeof beneficiaries.$inferSelect;
export type BeneficiaryCategory = (typeof beneficiaryCategory.enumValues)[number];
