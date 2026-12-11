import { z } from 'zod';
import { accountNumber, bankCode } from '../banks/banks.schemas.js';

export const BENEFICIARY_CATEGORIES = [
  'family',
  'personal',
  'rent',
  'utilities',
  'education',
  'bills',
  'other',
] as const;

const category = z.enum(BENEFICIARY_CATEGORIES).meta({ id: 'BeneficiaryCategory' });
const name = z
  .string()
  .trim()
  .min(1, { error: 'Enter a name.' })
  .max(80, { error: 'Use at most 80 characters.' });
const narration = z
  .string()
  .trim()
  .max(100, { error: 'Use at most 100 characters.' })
  .transform((value) => (value === '' ? null : value))
  .nullable();

export const beneficiarySchema = z
  .object({
    id: z.uuid(),
    name: z.string(),
    category,
    bankCode: z.string(),
    bankName: z.string(),
    accountNumber: z.string().meta({ description: 'Full number; mask it in the UI by default.' }),
    accountName: z.string().meta({ description: "The bank's name for the account holder." }),
    narration: z.string().nullable(),
    createdAt: z.iso.datetime(),
    updatedAt: z.iso.datetime(),
  })
  .meta({ id: 'Beneficiary' });

export const beneficiaryListSchema = z
  .object({ beneficiaries: z.array(beneficiarySchema) })
  .meta({ id: 'BeneficiaryList' });

export const createBeneficiaryBody = z
  .object({ name, category, bankCode, accountNumber, narration: narration.optional() })
  .strict()
  .meta({ id: 'CreateBeneficiaryRequest' });

export const updateBeneficiaryBody = z
  .object({
    name: name.optional(),
    category: category.optional(),
    bankCode: bankCode.optional(),
    accountNumber: accountNumber.optional(),
    narration: narration.optional(),
  })
  .strict()
  .refine((body) => Object.keys(body).length > 0, { error: 'Change at least one field.' })
  .meta({ id: 'UpdateBeneficiaryRequest' });

export const beneficiaryParams = z.object({ id: z.uuid({ error: 'Not found.' }) }).strict();

export type BeneficiaryDto = z.infer<typeof beneficiarySchema>;
export type CreateBeneficiaryInput = z.output<typeof createBeneficiaryBody>;
export type UpdateBeneficiaryInput = z.output<typeof updateBeneficiaryBody>;
