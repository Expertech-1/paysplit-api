import { z } from 'zod';
import { moneySchema, positiveMinorInput } from '../../openapi/common.js';

export const SPLIT_RULE_STATUSES = ['draft', 'active', 'paused'] as const;
export const MAX_PRIORITY = 10;

const name = z
  .string()
  .trim()
  .min(1, { error: 'Enter a rule name.' })
  .max(60, { error: 'Use at most 60 characters.' });
const priority = z
  .int({ error: 'Choose a priority from 1 to 10.' })
  .min(1, { error: 'Choose a priority from 1 to 10.' })
  .max(MAX_PRIORITY, { error: 'Choose a priority from 1 to 10.' })
  .meta({ description: '1 runs first, 10 last; ties run in the order the rules were created.' });
const destinationType = z.enum(['wallet', 'beneficiary']).meta({ id: 'SplitDestinationType' });
const status = z.enum(SPLIT_RULE_STATUSES).meta({ id: 'SplitRuleStatus' });

const allocationInput = z
  .discriminatedUnion('method', [
    z.object({ method: z.literal('fixed'), amountMinor: positiveMinorInput }).strict(),
    z
      .object({
        method: z.literal('percentage'),
        basisPoints: z
          .int({ error: 'Enter a percentage.' })
          .min(1, { error: 'Enter at least 0.01%.' })
          .max(10_000, { error: 'Enter at most 100%.' })
          .meta({ description: 'Hundredths of a percent: 2500 is 25%.' }),
      })
      .strict(),
  ])
  .meta({ id: 'SplitAllocationInput' });

export const splitAllocationSchema = z
  .discriminatedUnion('method', [
    z.object({ method: z.literal('fixed'), amount: moneySchema }),
    z.object({ method: z.literal('percentage'), basisPoints: z.int() }),
  ])
  .meta({ id: 'SplitAllocation' });

export const splitDestinationSchema = z
  .object({
    type: destinationType,
    id: z.uuid(),
    name: z.string(),
    category: z.string(),
  })
  .meta({ id: 'SplitDestination' });

export const splitRuleSchema = z
  .object({
    id: z.uuid(),
    name: z.string(),
    status,
    destination: splitDestinationSchema,
    allocation: splitAllocationSchema,
    priority: z.int(),
    blockedReason: z
      .enum(['kyc_required', 'salary_account_required'])
      .nullable()
      .meta({ description: 'Why the rule cannot move money yet (FR-17); null when it can.' }),
    createdAt: z.iso.datetime(),
    updatedAt: z.iso.datetime(),
  })
  .meta({ id: 'SplitRule' });

export const splitRuleListSchema = z
  .object({ rules: z.array(splitRuleSchema).meta({ description: 'In execution order.' }) })
  .meta({ id: 'SplitRuleList' });

export const listSplitRulesQuery = z.object({ status: status.optional() }).strict();

export const createSplitRuleBody = z
  .object({
    name,
    destinationType,
    destinationId: z.uuid({ error: 'Choose a destination.' }),
    allocation: allocationInput,
    priority,
  })
  .strict()
  .meta({ id: 'CreateSplitRuleRequest' });

export const updateSplitRuleBody = z
  .object({
    name: name.optional(),
    allocation: allocationInput.optional(),
    priority: priority.optional(),
  })
  .strict()
  .refine((body) => Object.keys(body).length > 0, { error: 'Change at least one field.' })
  .meta({ id: 'UpdateSplitRuleRequest' });

export const splitRuleParams = z.object({ id: z.uuid({ error: 'Not found.' }) }).strict();

export type SplitRuleDto = z.infer<typeof splitRuleSchema>;
export type SplitRuleBlockedReason = SplitRuleDto['blockedReason'];
export type AllocationInput = z.output<typeof allocationInput>;
export type CreateSplitRuleInput = z.output<typeof createSplitRuleBody>;
export type UpdateSplitRuleInput = z.output<typeof updateSplitRuleBody>;
