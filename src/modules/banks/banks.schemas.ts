import { z } from 'zod';

export const bankSchema = z.object({ code: z.string(), name: z.string() }).meta({ id: 'Bank' });

export const bankListSchema = z.object({ banks: z.array(bankSchema) }).meta({ id: 'BankList' });

export const bankCode = z.string().trim().min(1, { error: 'Choose a bank.' }).max(16);

/** NUBAN: every Nigerian bank account number has ten digits. */
export const accountNumber = z
  .string()
  .trim()
  .regex(/^\d{10}$/, { error: 'Enter the 10-digit account number.' });

export const resolveAccountBody = z
  .object({ bankCode, accountNumber })
  .strict()
  .meta({ id: 'ResolveAccountRequest' });

export const resolvedAccountSchema = z
  .object({ bankCode: z.string(), bankName: z.string(), accountName: z.string() })
  .meta({ id: 'ResolvedAccount' });

export type ResolvedAccountDto = z.infer<typeof resolvedAccountSchema>;
