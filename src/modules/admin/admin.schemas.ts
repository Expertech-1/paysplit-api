import { z } from 'zod';
import { moneySchema, positiveMinorInput } from '../../openapi/common.js';
import { personName } from '../auth/auth.schemas.js';
import { beneficiarySchema } from '../beneficiaries/beneficiaries.schemas.js';
import { kycStatusSchema } from '../kyc/kyc.schemas.js';
import { salaryReceiptSchema } from '../salary-accounts/salary-accounts.schemas.js';
import { splitRuleSchema } from '../split-rules/split-rules.schemas.js';
import { splitExecutionSchema, splitExecutionSummarySchema } from '../splits/splits.schemas.js';
import { walletSchema } from '../wallets/wallets.schemas.js';

const PAGE_LIMIT_MAX = 100;

const page = {
  limit: z.coerce.number().int().min(1).max(PAGE_LIMIT_MAX).default(20),
  offset: z.coerce.number().int().min(0).max(100_000).default(0),
};

const search = z
  .string()
  .trim()
  .max(100, { error: 'Use at most 100 characters.' })
  .optional()
  .transform((value) => value || undefined);

const isoDate = z.iso.datetime({ offset: true, error: 'Use an ISO 8601 date and time.' });

export const idParams = z.object({ id: z.uuid({ error: 'Not found.' }) }).strict();

const person = z.object({
  id: z.uuid(),
  firstName: z.string(),
  lastName: z.string(),
  email: z.email(),
});

export const payInEligibilitySchema = z
  .object({
    eligible: z.boolean(),
    reason: z
      .enum(['kyc_not_approved', 'salary_account_not_active'])
      .nullable()
      .meta({ description: 'Why the user cannot get a test pay-in; null when eligible.' }),
  })
  .meta({ id: 'PayInEligibility' });

const salaryAccountStatus = z.enum(['not_requested', 'pending', 'active', 'failed']);

export const adminUserSummarySchema = z
  .object({
    ...person.shape,
    emailVerified: z.boolean(),
    kycStatus: z.enum(['not_started', 'in_progress', 'action_required', 'approved']),
    salaryAccountStatus,
    payInEligibility: payInEligibilitySchema,
    createdAt: z.iso.datetime(),
  })
  .meta({ id: 'AdminUserSummary' });

export const adminUserListSchema = z
  .object({ users: z.array(adminUserSummarySchema), total: z.int() })
  .meta({ id: 'AdminUserList' });

export const listUsersQuery = z
  .object({ search: search.meta({ description: 'Name or email contains.' }), ...page })
  .strict();

export const adminOverviewSchema = z
  .object({
    users: z.object({ total: z.int(), verified: z.int(), unverified: z.int() }),
    confirmedSalary: z.array(moneySchema).meta({
      description: 'Salary paid in through PaySplit, per currency. Test pay-ins excluded.',
    }),
    confirmedTestPayIns: z
      .array(moneySchema)
      .meta({ description: 'Admin test pay-ins confirmed by the provider, per currency.' }),
  })
  .meta({ id: 'AdminOverview' });

export const adminBeneficiarySchema = beneficiarySchema
  .omit({ accountNumber: true })
  .extend({ accountNumberLast4: z.string() })
  .meta({ id: 'AdminBeneficiary' });

export const adminSalaryReceiptSchema = salaryReceiptSchema
  .extend({
    user: person,
    provider: z.string(),
    providerReference: z.string(),
    fee: moneySchema,
    splitStatus: z.enum(['split', 'not_split']).meta({
      description:
        'split: a split (automatic, Run Now or test) has taken this pay-in into account.',
    }),
  })
  .meta({ id: 'AdminSalaryReceipt' });

export const adminSalaryReceiptListSchema = z
  .object({ receipts: z.array(adminSalaryReceiptSchema), total: z.int() })
  .meta({ id: 'AdminSalaryReceiptList' });

export const adminSalaryReceiptDetailSchema = adminSalaryReceiptSchema
  .extend({
    adminPayInId: z.uuid().nullable(),
    split: splitExecutionSchema
      .nullable()
      .meta({ description: 'The split of this pay-in; null when not split or split by Run Now.' }),
  })
  .meta({ id: 'AdminSalaryReceiptDetail' });

export const listSalaryReceiptsQuery = z
  .object({
    search: search.meta({ description: 'User name or email, or provider reference, contains.' }),
    userId: z.uuid({ error: 'Not found.' }).optional(),
    origin: z.enum(['collection_account', 'admin_test']).optional(),
    splitStatus: z.enum(['split', 'not_split']).optional(),
    from: isoDate.optional().meta({ description: 'Paid at or after.' }),
    to: isoDate.optional().meta({ description: 'Paid before.' }),
    ...page,
  })
  .strict();

const payInStatus = z.enum(['queued', 'pending', 'confirmed', 'failed']).meta({
  id: 'AdminPayInStatus',
  description:
    'queued: not sent yet. pending: the provider took it and has not confirmed it. confirmed: the provider confirmed the money arrived. failed: the provider refused it.',
});

const payInFields = {
  id: z.uuid().meta({ description: 'Also the provider reference.' }),
  status: payInStatus,
  failureReason: z.string().nullable(),
  checkoutUrl: z.url().nullable().meta({
    description:
      "While pending: the provider's sandbox checkout. Open it and pay with the gateway's test card; the pay-in is confirmed by the provider's webhook.",
  }),
  user: person,
  admin: person.omit({ email: true }),
  submitted: moneySchema,
  confirmed: moneySchema.nullable().meta({ description: 'What the provider confirmed.' }),
  salaryReceiptId: z.uuid().nullable(),
  createdAt: z.iso.datetime(),
  confirmedAt: z.iso.datetime().nullable(),
};

export const adminPayInSummarySchema = z
  .object({ ...payInFields, split: splitExecutionSummarySchema.nullable() })
  .meta({ id: 'AdminPayInSummary' });

export const adminPayInSchema = z
  .object({
    ...payInFields,
    split: splitExecutionSchema
      .nullable()
      .meta({ description: 'The split of the confirmed pay-in, once it has run.' }),
  })
  .meta({ id: 'AdminPayIn' });

export const adminPayInListSchema = z
  .object({ payIns: z.array(adminPayInSummarySchema), total: z.int() })
  .meta({ id: 'AdminPayInList' });

export const listPayInsQuery = z
  .object({ userId: z.uuid({ error: 'Not found.' }).optional(), ...page })
  .strict();

export const createPayInBody = z
  .object({
    userId: z.uuid({ error: 'Choose a user.' }),
    amountMinor: positiveMinorInput,
    idempotencyKey: z.uuid({ error: 'Send a new UUID for each pay-in.' }).meta({
      description:
        'Made once when the admin opens the review; repeating it returns the same pay-in.',
    }),
  })
  .strict()
  .meta({ id: 'CreateAdminPayInRequest' });

export const adminUserDetailSchema = z
  .object({
    user: adminUserSummarySchema.extend({
      country: z.string().nullable(),
      phoneNumber: z.string().nullable(),
    }),
    kyc: kycStatusSchema,
    salaryAccount: z.object({
      status: salaryAccountStatus,
      bankName: z.string().nullable(),
      accountName: z.string().nullable(),
      accountNumberLast4: z.string().nullable(),
      balance: moneySchema.nullable(),
    }),
    salaryReceipts: z
      .array(adminSalaryReceiptSchema)
      .meta({ description: 'Newest first, up to 20.' }),
    wallets: z.array(walletSchema),
    beneficiaries: z.array(adminBeneficiarySchema),
    splitRules: z.array(splitRuleSchema),
    splits: z.array(splitExecutionSummarySchema).meta({ description: 'Newest first, up to 20.' }),
    payIns: z.array(adminPayInSummarySchema).meta({ description: 'Newest first, up to 20.' }),
  })
  .meta({ id: 'AdminUserDetail' });

export const auditEventSchema = z
  .object({
    id: z.uuid(),
    occurredAt: z.iso.datetime(),
    action: z.string(),
    actor: person
      .omit({ email: true })
      .extend({ email: z.email(), role: z.enum(['user', 'admin']) })
      .nullable()
      .meta({ description: 'Null for work the system did.' }),
    subjectType: z.string().nullable(),
    subjectId: z.string().nullable(),
    ip: z.string().nullable(),
    userAgent: z.string().nullable(),
    metadata: z.record(z.string(), z.unknown()),
  })
  .meta({ id: 'AuditEvent' });

export const auditEventListSchema = z
  .object({ events: z.array(auditEventSchema), total: z.int() })
  .meta({ id: 'AuditEventList' });

export const listAuditEventsQuery = z
  .object({
    action: z
      .string()
      .trim()
      .regex(/^[a-z_]+(\.[a-z_]+)?$/, { error: 'Use an action such as auth.login_succeeded.' })
      .optional()
      .meta({ description: 'An action, or a prefix such as "auth".' }),
    actorUserId: z.uuid({ error: 'Not found.' }).optional(),
    subjectId: z.string().trim().max(100).optional(),
    from: isoDate.optional(),
    to: isoDate.optional(),
    ...page,
  })
  .strict();

export const updateAdminProfileBody = z
  .object({
    firstName: personName,
    lastName: personName,
    phoneNumber: z.string().trim().min(1, { error: 'Required.' }).max(32),
  })
  .strict()
  .meta({ id: 'UpdateAdminProfileRequest' });

export type AdminUserSummaryDto = z.infer<typeof adminUserSummarySchema>;
export type AdminUserDetailDto = z.infer<typeof adminUserDetailSchema>;
export type AdminOverviewDto = z.infer<typeof adminOverviewSchema>;
export type AdminSalaryReceiptDto = z.infer<typeof adminSalaryReceiptSchema>;
export type AdminSalaryReceiptDetailDto = z.infer<typeof adminSalaryReceiptDetailSchema>;
export type AdminPayInDto = z.infer<typeof adminPayInSchema>;
export type AdminPayInSummaryDto = z.infer<typeof adminPayInSummarySchema>;
export type AuditEventDto = z.infer<typeof auditEventSchema>;
export type PayInEligibilityDto = z.infer<typeof payInEligibilitySchema>;
export type ListSalaryReceiptsQuery = z.output<typeof listSalaryReceiptsQuery>;
export type ListAuditEventsQuery = z.output<typeof listAuditEventsQuery>;
export type UpdateAdminProfileInput = z.output<typeof updateAdminProfileBody>;
