import type { CurrencyCode } from '../money/money.js';
import type { Posting } from './posting.js';

/**
 * Salary set aside for a payout to a beneficiary: it leaves the user's salary account at split
 * time and waits in clearing until the provider says how the transfer ended.
 */
export function transferReservationPosting(input: {
  reference: string;
  currency: CurrencyCode;
  amountMinor: bigint;
  accounts: { salary: string; clearing: string };
  description?: string;
}): Posting {
  if (input.amountMinor <= 0n) throw new RangeError('A transfer must be a positive amount');
  return {
    reference: input.reference,
    kind: 'beneficiary_transfer',
    currency: input.currency,
    ...(input.description !== undefined && { description: input.description }),
    lines: [
      { accountId: input.accounts.salary, amountMinor: input.amountMinor },
      { accountId: input.accounts.clearing, amountMinor: -input.amountMinor },
    ],
  };
}

/**
 * A payout that arrived: clearing is emptied and the money (plus the provider's fee, which
 * PaySplit absorbs) leaves our balance at the provider.
 */
export function transferSettlementPosting(input: {
  reference: string;
  currency: CurrencyCode;
  amountMinor: bigint;
  feeMinor: bigint;
  accounts: { clearing: string; settlement: string; fees: string };
}): Posting {
  const { amountMinor, feeMinor, accounts } = input;
  if (amountMinor <= 0n) throw new RangeError('A transfer must be a positive amount');
  if (feeMinor < 0n) throw new RangeError('A transfer fee cannot be negative');
  return {
    reference: input.reference,
    kind: 'beneficiary_transfer',
    currency: input.currency,
    lines: [
      { accountId: accounts.clearing, amountMinor },
      ...(feeMinor > 0n ? [{ accountId: accounts.fees, amountMinor: feeMinor }] : []),
      { accountId: accounts.settlement, amountMinor: -(amountMinor + feeMinor) },
    ],
  };
}

/** A provider fee reported after the transfer was settled without one. */
export function transferFeePosting(input: {
  reference: string;
  currency: CurrencyCode;
  feeMinor: bigint;
  accounts: { settlement: string; fees: string };
}): Posting {
  if (input.feeMinor <= 0n) throw new RangeError('A fee adjustment must be a positive amount');
  return {
    reference: input.reference,
    kind: 'beneficiary_transfer',
    currency: input.currency,
    lines: [
      { accountId: input.accounts.fees, amountMinor: input.feeMinor },
      { accountId: input.accounts.settlement, amountMinor: -input.feeMinor },
    ],
  };
}
