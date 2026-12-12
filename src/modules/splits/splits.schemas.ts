import { z } from 'zod';
import { moneySchema } from '../../openapi/common.js';

const destinationType = z.enum(['wallet', 'beneficiary']);
const skipReason = z.enum(['insufficient_funds', 'rounds_to_zero']).meta({ id: 'SplitSkipReason' });

const destination = z.object({ type: destinationType, id: z.uuid(), name: z.string() });

export const splitTransferSchema = z
  .object({
    status: z.enum(['queued', 'pending', 'successful', 'failed', 'reversed']),
    reference: z.string().meta({ description: 'Our reference, also used at the provider.' }),
    providerReference: z.string().nullable(),
    bankName: z.string(),
    accountNumberLast4: z.string(),
    accountName: z.string(),
    fee: moneySchema.nullable(),
    failureReason: z.string().nullable(),
    completedAt: z.iso.datetime().nullable(),
  })
  .meta({ id: 'SplitTransfer' });

export const splitAllocationResultSchema = z
  .object({
    id: z.uuid(),
    ruleId: z.uuid(),
    ruleName: z.string(),
    priority: z.int(),
    method: z.enum(['fixed', 'percentage']),
    basisPoints: z.int().nullable(),
    destination,
    requested: moneySchema,
    allocated: moneySchema.meta({ description: 'Zero for skipped and failed allocations.' }),
    availableAtTurn: moneySchema.meta({ description: 'Funds left when the rule ran.' }),
    status: z.enum(['pending', 'successful', 'failed', 'skipped']),
    skipReason: skipReason.nullable(),
    transfer: splitTransferSchema.nullable(),
  })
  .meta({ id: 'SplitAllocationResult' });

const totals = z.object({
  toWallets: moneySchema,
  toBeneficiaries: moneySchema.meta({ description: 'Transfers that arrived.' }),
  pending: moneySchema.meta({ description: 'Transfers still on their way.' }),
  remaining: moneySchema.meta({ description: 'Left in the salary account by this split.' }),
});

const executionFields = {
  id: z.uuid(),
  trigger: z.enum(['automatic', 'manual', 'admin_test']).meta({
    description:
      'automatic: the pay cycle split of a pay-in. manual: Run Now. admin_test: the split of a PaySplit test pay-in.',
  }),
  payCycle: z.string().meta({ examples: ['2026-12'] }),
  status: z.enum(['pending', 'successful', 'partially_completed', 'failed']),
  salary: moneySchema.meta({
    description:
      'The pay-in (automatic, admin_test) or the unallocated salary (Run Now) the split used.',
  }),
  totals,
  createdAt: z.iso.datetime(),
  completedAt: z.iso.datetime().nullable(),
};

export const splitExecutionSummarySchema = z
  .object(executionFields)
  .meta({ id: 'SplitExecutionSummary' });

export const splitExecutionSchema = z
  .object({ ...executionFields, allocations: z.array(splitAllocationResultSchema) })
  .meta({ id: 'SplitExecution' });

export const splitExecutionListSchema = z
  .object({ executions: z.array(splitExecutionSummarySchema) })
  .meta({ id: 'SplitExecutionList' });

export const splitPreviewSchema = z
  .object({
    available: moneySchema.nullable().meta({
      description: 'Salary not yet allocated; null without a salary account.',
    }),
    blockedReason: z
      .enum(['kyc_required', 'salary_account_required', 'no_active_rules', 'nothing_to_split'])
      .nullable(),
    allocations: z.array(
      z.object({
        ruleId: z.uuid(),
        ruleName: z.string(),
        priority: z.int(),
        destination,
        requested: moneySchema,
        outcome: z.enum(['allocate', 'skip']),
        skipReason: skipReason.nullable(),
      }),
    ),
    allocated: moneySchema.nullable(),
    remaining: moneySchema.nullable(),
  })
  .meta({ id: 'SplitPreview' });

export const listSplitsQuery = z
  .object({
    limit: z.coerce.number().int().min(1).max(100).default(20),
  })
  .strict();

export const runSplitBody = z
  .object({
    idempotencyKey: z.uuid({ error: 'Send a new UUID for each Run Now.' }).meta({
      description: 'Made once when the user opens the review; repeating it returns the same run.',
    }),
  })
  .strict()
  .meta({ id: 'RunSplitRequest' });

export const splitParams = z.object({ id: z.uuid({ error: 'Not found.' }) }).strict();

export type SplitExecutionDto = z.infer<typeof splitExecutionSchema>;
export type SplitExecutionSummaryDto = z.infer<typeof splitExecutionSummarySchema>;
export type SplitAllocationResultDto = z.infer<typeof splitAllocationResultSchema>;
export type SplitPreviewDto = z.infer<typeof splitPreviewSchema>;
