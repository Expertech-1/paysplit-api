import { sql } from 'drizzle-orm';
import {
  bigint,
  char,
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
import { users } from './users.js';
import { wallets } from './wallets.js';

export const currency = () => char('currency', { length: 3 }).notNull();
export const updatedAt = () =>
  timestampTz('updated_at')
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date());

export const splitDestinationType = pgEnum('split_destination_type', ['wallet', 'beneficiary']);
export const splitMethod = pgEnum('split_method', ['fixed', 'percentage']);
export const splitRuleStatus = pgEnum('split_rule_status', ['draft', 'active', 'paused']);

/**
 * How much salary goes to one wallet or beneficiary (FR-14/15). One live rule per destination.
 * Fixed rules hold an amount, percentage rules basis points of the salary. Removing one sets
 * deleted_at, so executions that used it keep pointing at it.
 */
export const splitRules = pgTable(
  'split_rules',
  {
    id: id(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    name: text('name').notNull(),
    destinationType: splitDestinationType('destination_type').notNull(),
    walletId: uuid('wallet_id').references(() => wallets.id, { onDelete: 'restrict' }),
    beneficiaryId: uuid('beneficiary_id').references(() => beneficiaries.id, {
      onDelete: 'restrict',
    }),
    method: splitMethod('method').notNull(),
    amountMinor: bigint('amount_minor', { mode: 'bigint' }),
    basisPoints: integer('basis_points'),
    currency: currency(),
    priority: integer('priority').notNull(),
    status: splitRuleStatus('status').notNull().default('draft'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    deletedAt: timestampTz('deleted_at'),
  },
  (table) => [
    index('split_rules_user_id_idx').on(table.userId, table.priority, table.createdAt),
    uniqueIndex('split_rules_wallet_key')
      .on(table.walletId)
      .where(sql`${table.deletedAt} is null`),
    uniqueIndex('split_rules_beneficiary_key')
      .on(table.beneficiaryId)
      .where(sql`${table.deletedAt} is null`),
    check(
      'split_rules_destination_check',
      sql`(${table.destinationType} = 'wallet' and ${table.walletId} is not null and ${table.beneficiaryId} is null) or (${table.destinationType} = 'beneficiary' and ${table.beneficiaryId} is not null and ${table.walletId} is null)`,
    ),
    check(
      'split_rules_allocation_check',
      sql`(${table.method} = 'fixed' and ${table.amountMinor} > 0 and ${table.basisPoints} is null) or (${table.method} = 'percentage' and ${table.basisPoints} between 1 and 10000 and ${table.amountMinor} is null)`,
    ),
    check('split_rules_priority_check', sql`${table.priority} between 1 and 10`),
    check('split_rules_currency_check', sql`${table.currency} ~ '^[A-Z]{3}$'`),
  ],
);

export type SplitRule = typeof splitRules.$inferSelect;
export type SplitRuleStatus = (typeof splitRuleStatus.enumValues)[number];
export type SplitMethod = (typeof splitMethod.enumValues)[number];
export type SplitDestinationType = (typeof splitDestinationType.enumValues)[number];
