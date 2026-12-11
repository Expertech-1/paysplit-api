import type { CurrencyCode } from '../money/money.js';
import type { Posting } from './posting.js';

export interface SalaryReceiptInput {
  reference: string;
  currency: CurrencyCode;
  amountMinor: bigint;
  /** What the provider kept; PaySplit absorbs it, so the user is credited the full amount. */
  feeMinor: bigint;
  accounts: { salary: string; settlement: string; fees: string };
}

/**
 * Money received for a user: the provider owes us the amount less its fee (settlement debit),
 * the fee is our expense (fees debit), and we owe the user the full amount (salary credit).
 */
export function salaryReceiptPosting(input: SalaryReceiptInput): Posting {
  const { amountMinor, feeMinor, accounts } = input;
  if (amountMinor <= 0n) throw new RangeError('A salary receipt must be a positive amount');
  if (feeMinor < 0n || feeMinor >= amountMinor) {
    throw new RangeError('A salary receipt fee must be at least zero and below the amount');
  }
  return {
    reference: input.reference,
    kind: 'salary_receipt',
    currency: input.currency,
    lines: [
      { accountId: accounts.settlement, amountMinor: amountMinor - feeMinor },
      ...(feeMinor > 0n ? [{ accountId: accounts.fees, amountMinor: feeMinor }] : []),
      { accountId: accounts.salary, amountMinor: -amountMinor },
    ],
  };
}
