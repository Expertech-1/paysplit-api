import { z } from 'zod';
import { transactionStatuses, transactionTypes } from '../../db/schema/index.js';
import { moneySchema } from '../../openapi/common.js';

const PAGE_LIMIT_MAX = 100;
/** A statement covers at most about a year, so one download stays small. */
export const STATEMENT_MAX_DAYS = 366;

const day = z.iso.date({ error: 'Use a date like 2026-12-31.' });

export const transactionTypeSchema = z.enum(transactionTypes).meta({
  id: 'TransactionType',
  description:
    'salary_received: money paid into the salary account. test_pay_in: a PaySplit test pay-in, never real salary. wallet_allocation: salary moved to a wallet by a split. wallet_withdrawal: money moved from a wallet back to the salary account. beneficiary_transfer: a payout to a beneficiary. reversal: money returned to the salary account after a payout failed or was reversed.',
});

export const transactionStatusSchema = z.enum(transactionStatuses).meta({
  id: 'TransactionStatus',
  description:
    'pending: waiting for the bank. retrying: sent without a clear answer; it is checked with the bank and sent again if needed, never twice. successful, failed, reversed: final (only a successful payout can later be reversed).',
});

const partySchema = z
  .object({
    type: z.enum(['salary_account', 'wallet', 'beneficiary', 'external']),
    id: z.uuid().nullable().meta({ description: 'The wallet or beneficiary id.' }),
    name: z.string(),
    detail: z
      .string()
      .nullable()
      .meta({ description: 'Bank and masked account number, where known.' }),
  })
  .meta({ id: 'TransactionParty' });

const summaryFields = {
  id: z.uuid().meta({ description: 'The transaction reference.' }),
  type: transactionTypeSchema,
  status: transactionStatusSchema,
  direction: z.enum(['in', 'out', 'internal']).meta({
    description: 'in: added to your money. out: left it. internal: moved between your accounts.',
  }),
  amount: moneySchema,
  description: z.string(),
  category: z
    .string()
    .nullable()
    .meta({ description: 'Wallet or beneficiary category; "salary" for pay-ins.' }),
  source: partySchema,
  destination: partySchema,
  receiptAvailable: z.boolean().meta({ description: 'True once the transaction is successful.' }),
  createdAt: z.iso.datetime(),
};

export const transactionSummarySchema = z.object(summaryFields).meta({ id: 'TransactionSummary' });

export const transactionSchema = z
  .object({
    ...summaryFields,
    providerReference: z
      .string()
      .nullable()
      .meta({ description: "The payment provider's reference, where available." }),
    fee: moneySchema.nullable().meta({
      description: "The provider's fee. PaySplit pays it: it is never taken from your money.",
    }),
    statusNote: z
      .string()
      .nullable()
      .meta({ description: 'Why a transaction is not successful and what you can do next.' }),
    split: z
      .object({ executionId: z.uuid(), ruleId: z.uuid(), ruleName: z.string() })
      .nullable()
      .meta({ description: 'The split and rule that made this transaction.' }),
    relatedTransactionId: z.uuid().nullable().meta({
      description: 'For a reversal, the transaction it undid; for a returned payout, the reversal.',
    }),
    narration: z.string().nullable(),
    completedAt: z.iso.datetime().nullable(),
  })
  .meta({ id: 'Transaction' });

export const transactionListSchema = z
  .object({ transactions: z.array(transactionSummarySchema), total: z.int() })
  .meta({ id: 'TransactionList' });

const dateRange = {
  from: day.optional().meta({ description: 'First day included (Africa/Lagos).' }),
  to: day.optional().meta({ description: 'Last day included (Africa/Lagos).' }),
};

function toNotBeforeFrom(range: { from?: string | undefined; to?: string | undefined }) {
  return !range.from || !range.to || range.from <= range.to;
}
const toBeforeFrom = { error: 'Choose an end date on or after the start date.', path: ['to'] };

export const listTransactionsQuery = z
  .object({
    type: transactionTypeSchema.optional(),
    status: transactionStatusSchema.optional(),
    walletId: z.uuid({ error: 'Choose a wallet.' }).optional(),
    beneficiaryId: z.uuid({ error: 'Choose a beneficiary.' }).optional(),
    ...dateRange,
    search: z
      .string()
      .trim()
      .max(100, { error: 'Use at most 100 characters.' })
      .optional()
      .transform((value) => value || undefined)
      .meta({ description: 'Description, reference or name contains.' }),
    limit: z.coerce.number().int().min(1).max(PAGE_LIMIT_MAX).default(20),
    offset: z.coerce.number().int().min(0).max(100_000).default(0),
  })
  .strict()
  .refine(toNotBeforeFrom, toBeforeFrom);

export const transactionParams = z.object({ id: z.uuid({ error: 'Not found.' }) }).strict();

const DAY_MS = 24 * 60 * 60 * 1000;

export const statementQuery = z
  .object({
    from: day,
    to: day,
    format: z.enum(['pdf', 'csv']),
    currency: z.enum(['NGN']).default('NGN'),
  })
  .strict()
  .refine(toNotBeforeFrom, toBeforeFrom)
  .refine(({ from, to }) => (Date.parse(to) - Date.parse(from)) / DAY_MS < STATEMENT_MAX_DAYS, {
    error: `Choose a period of at most ${String(STATEMENT_MAX_DAYS)} days.`,
    path: ['to'],
  });

export type TransactionDto = z.infer<typeof transactionSchema>;
export type TransactionSummaryDto = z.infer<typeof transactionSummarySchema>;
export type ListTransactionsQuery = z.infer<typeof listTransactionsQuery>;
export type StatementQuery = z.infer<typeof statementQuery>;
