import { describe, expect, it } from 'vitest';
import { internalTransferPosting } from '../../src/core/ledger/internal-transfer.js';
import { assertBalancedPosting } from '../../src/core/ledger/posting.js';

const base = {
  reference: 'wallet_withdrawal:w:k',
  kind: 'wallet_withdrawal' as const,
  currency: 'NGN',
  from: 'wallet',
  to: 'salary',
};

describe('internalTransferPosting', () => {
  it('debits the source and credits the destination', () => {
    const posting = internalTransferPosting({ ...base, amountMinor: 1_500n });
    expect(posting.lines).toEqual([
      { accountId: 'wallet', amountMinor: 1_500n },
      { accountId: 'salary', amountMinor: -1_500n },
    ]);
    expect(() => {
      assertBalancedPosting(posting);
    }).not.toThrow();
  });

  it('refuses zero, negative and same-account transfers', () => {
    expect(() => internalTransferPosting({ ...base, amountMinor: 0n })).toThrow(RangeError);
    expect(() => internalTransferPosting({ ...base, amountMinor: -1n })).toThrow(RangeError);
    expect(() => internalTransferPosting({ ...base, to: 'wallet', amountMinor: 1n })).toThrow(
      RangeError,
    );
  });
});
