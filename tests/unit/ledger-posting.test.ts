import { describe, expect, it } from 'vitest';
import {
  assertBalancedPosting,
  reversalOf,
  UnbalancedPostingError,
  type Posting,
} from '../../src/core/ledger/posting.js';

const balanced: Posting = {
  reference: 'salary:1',
  kind: 'salary_receipt',
  currency: 'NGN',
  lines: [
    { accountId: 'settlement', amountMinor: 50_000_000n },
    { accountId: 'salary', amountMinor: -50_000_000n },
  ],
};

describe('assertBalancedPosting', () => {
  it('accepts lines that sum to zero', () => {
    expect(() => {
      assertBalancedPosting(balanced);
    }).not.toThrow();
  });

  it('accepts a split across several accounts', () => {
    expect(() => {
      assertBalancedPosting({
        ...balanced,
        lines: [
          { accountId: 'salary', amountMinor: 100n },
          { accountId: 'wallet-a', amountMinor: -33n },
          { accountId: 'wallet-b', amountMinor: -67n },
        ],
      });
    }).not.toThrow();
  });

  it('rejects lines that do not sum to zero, even by one kobo', () => {
    expect(() => {
      assertBalancedPosting({
        ...balanced,
        lines: [
          { accountId: 'a', amountMinor: 100n },
          { accountId: 'b', amountMinor: -99n },
        ],
      });
    }).toThrow(UnbalancedPostingError);
  });

  it('rejects fewer than two lines', () => {
    expect(() => {
      assertBalancedPosting({ ...balanced, lines: [{ accountId: 'a', amountMinor: 1n }] });
    }).toThrow(/at least two lines/);
  });

  it('rejects zero-amount lines', () => {
    expect(() => {
      assertBalancedPosting({
        ...balanced,
        lines: [
          { accountId: 'a', amountMinor: 0n },
          { accountId: 'b', amountMinor: 0n },
        ],
      });
    }).toThrow(/cannot be zero/);
  });

  it('rejects an invalid currency and an empty reference', () => {
    expect(() => {
      assertBalancedPosting({ ...balanced, currency: 'naira' });
    }).toThrow(RangeError);
    expect(() => {
      assertBalancedPosting({ ...balanced, reference: ' ' });
    }).toThrow(/reference/);
  });

  it('handles amounts beyond Number.MAX_SAFE_INTEGER exactly', () => {
    const huge = 9_007_199_254_740_993n;
    expect(() => {
      assertBalancedPosting({
        ...balanced,
        lines: [
          { accountId: 'a', amountMinor: huge },
          { accountId: 'b', amountMinor: -huge },
        ],
      });
    }).not.toThrow();
  });
});

describe('reversalOf', () => {
  it('negates every line and links to the original', () => {
    const reversal = reversalOf({ id: 'tx-1', ...balanced }, 'reversal:tx-1');
    expect(reversal).toEqual({
      reference: 'reversal:tx-1',
      kind: 'reversal',
      currency: 'NGN',
      reversesTransactionId: 'tx-1',
      lines: [
        { accountId: 'settlement', amountMinor: -50_000_000n },
        { accountId: 'salary', amountMinor: 50_000_000n },
      ],
    });
    expect(() => {
      assertBalancedPosting(reversal);
    }).not.toThrow();
  });
});
