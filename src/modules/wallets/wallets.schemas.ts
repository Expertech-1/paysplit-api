import { z } from 'zod';
import { moneySchema, positiveMinorInput } from '../../openapi/common.js';

export const WALLET_CATEGORIES = [
  'savings',
  'emergency',
  'rent',
  'education',
  'travel',
  'business',
  'other',
] as const;

const category = z.enum(WALLET_CATEGORIES).meta({ id: 'WalletCategory' });
const name = z
  .string()
  .trim()
  .min(1, { error: 'Enter a name.' })
  .max(60, { error: 'Use at most 60 characters.' });
const target = positiveMinorInput.nullable();

export const walletSchema = z
  .object({
    id: z.uuid(),
    name: z.string(),
    category,
    balance: moneySchema,
    target: moneySchema.nullable(),
    /** Balance against target in basis points, capped at 10000; null without a target. */
    targetProgressBps: z.int().min(0).max(10_000).nullable(),
    createdAt: z.iso.datetime(),
    updatedAt: z.iso.datetime(),
  })
  .meta({ id: 'Wallet' });

export const walletListSchema = z
  .object({ wallets: z.array(walletSchema), totalBalance: moneySchema.nullable() })
  .meta({ id: 'WalletList' });

export const createWalletBody = z
  .object({ name, category, targetMinor: target.optional() })
  .strict()
  .meta({ id: 'CreateWalletRequest' });

export const updateWalletBody = z
  .object({ name: name.optional(), category: category.optional(), targetMinor: target.optional() })
  .strict()
  .refine((body) => Object.keys(body).length > 0, { error: 'Change at least one field.' })
  .meta({ id: 'UpdateWalletRequest' });

export const withdrawFromWalletBody = z
  .object({
    amountMinor: positiveMinorInput,
    idempotencyKey: z.uuid({ error: 'Send a new UUID for each withdrawal.' }).meta({
      description: 'A UUID made once per withdrawal; repeating it never moves money twice.',
    }),
  })
  .strict()
  .meta({ id: 'WithdrawFromWalletRequest' });

export const walletParams = z.object({ id: z.uuid({ error: 'Not found.' }) }).strict();

export type WalletDto = z.infer<typeof walletSchema>;
export type WalletListDto = z.infer<typeof walletListSchema>;
export type CreateWalletInput = z.output<typeof createWalletBody>;
export type WithdrawFromWalletInput = z.output<typeof withdrawFromWalletBody>;
export type UpdateWalletInput = z.output<typeof updateWalletBody>;
