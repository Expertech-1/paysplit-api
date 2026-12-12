import type { CurrencyCode } from '../money/money.js';
import type { LedgerTransactionKind, Posting } from './posting.js';

/**
 * Money the user owns moving between two of their own accounts (salary and wallets). Both are
 * credit-normal, so the source is debited and the destination credited.
 */
export function internalTransferPosting(input: {
  reference: string;
  kind: Extract<LedgerTransactionKind, 'wallet_allocation' | 'wallet_withdrawal'>;
  currency: CurrencyCode;
  amountMinor: bigint;
  from: string;
  to: string;
  description?: string;
}): Posting {
  if (input.amountMinor <= 0n) throw new RangeError('A transfer must be a positive amount');
  if (input.from === input.to) throw new RangeError('A transfer needs two different accounts');
  return {
    reference: input.reference,
    kind: input.kind,
    currency: input.currency,
    ...(input.description !== undefined && { description: input.description }),
    lines: [
      { accountId: input.from, amountMinor: input.amountMinor },
      { accountId: input.to, amountMinor: -input.amountMinor },
    ],
  };
}
