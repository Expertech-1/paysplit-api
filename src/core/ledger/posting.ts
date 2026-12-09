import { assertCurrencyCode, sumMinor, type CurrencyCode } from '../money/money.js';

export type LedgerTransactionKind =
  | 'salary_receipt'
  | 'wallet_allocation'
  | 'wallet_withdrawal'
  | 'beneficiary_transfer'
  | 'reversal';

/** Positive amount debits the account, negative credits it. */
export interface PostingLine {
  accountId: string;
  amountMinor: bigint;
}

export interface Posting {
  reference: string;
  kind: LedgerTransactionKind;
  currency: CurrencyCode;
  lines: readonly PostingLine[];
  reversesTransactionId?: string;
  description?: string;
}

export class UnbalancedPostingError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UnbalancedPostingError';
  }
}

/** Checks the double-entry rules before anything reaches the database (which checks again). */
export function assertBalancedPosting(posting: Posting): void {
  assertCurrencyCode(posting.currency);
  if (posting.reference.trim() === '')
    throw new UnbalancedPostingError('Posting needs a reference');
  if (posting.lines.length < 2) {
    throw new UnbalancedPostingError('A posting needs at least two lines');
  }
  if (posting.lines.some((line) => line.amountMinor === 0n)) {
    throw new UnbalancedPostingError('Posting lines cannot be zero');
  }
  const total = sumMinor(posting.lines.map((line) => line.amountMinor));
  if (total !== 0n) {
    throw new UnbalancedPostingError(`Posting does not balance: lines sum to ${total}`);
  }
}

/** The posting that cancels another: same accounts, opposite signs. */
export function reversalOf(
  original: { id: string; currency: CurrencyCode; lines: readonly PostingLine[] },
  reference: string,
): Posting {
  return {
    reference,
    kind: 'reversal',
    currency: original.currency,
    reversesTransactionId: original.id,
    lines: original.lines.map((line) => ({ ...line, amountMinor: -line.amountMinor })),
  };
}
