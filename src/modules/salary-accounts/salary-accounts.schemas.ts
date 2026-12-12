import { z } from 'zod';
import { moneySchema } from '../../openapi/common.js';

export const salaryReceiptSchema = z
  .object({
    id: z.uuid(),
    amount: moneySchema,
    senderName: z.string().nullable(),
    senderBank: z.string().nullable(),
    narration: z.string().nullable(),
    paidAt: z.iso.datetime(),
    origin: z.enum(['collection_account', 'admin_test']).meta({
      id: 'SalaryReceiptOrigin',
      description:
        'collection_account: paid into the salary account. admin_test: a PaySplit test pay-in, not a real salary payment.',
    }),
  })
  .meta({ id: 'SalaryReceipt' });

export const salaryAccountSchema = z
  .object({
    status: z.enum(['not_requested', 'pending', 'active', 'failed']).meta({
      description:
        'not_requested: KYC not approved yet or never asked. pending: the provider is opening it. failed: ask again with POST.',
    }),
    account: z
      .object({
        accountNumber: z.string().meta({ description: 'Full number: the user shares it.' }),
        accountName: z.string(),
        bankName: z.string(),
      })
      .nullable()
      .meta({ description: 'Set once status is active.' }),
    balance: moneySchema
      .nullable()
      .meta({ description: 'Salary received and not yet split; null until requested.' }),
    recentReceipts: z.array(salaryReceiptSchema).meta({ description: 'Newest first, up to 5.' }),
  })
  .meta({ id: 'SalaryAccount' });

export type SalaryAccountDto = z.infer<typeof salaryAccountSchema>;
