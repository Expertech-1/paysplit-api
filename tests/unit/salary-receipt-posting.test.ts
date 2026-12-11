import { describe, expect, it } from 'vitest';
import { assertBalancedPosting } from '../../src/core/ledger/posting.js';
import { salaryReceiptPosting } from '../../src/core/ledger/salary-receipt.js';

const accounts = { salary: 'salary', settlement: 'settlement', fees: 'fees' };
const receipt = (amountMinor: bigint, feeMinor: bigint) =>
  salaryReceiptPosting({
    reference: 'salary_receipt:paystack:1',
    currency: 'NGN',
    amountMinor,
    feeMinor,
    accounts,
  });

describe('salary receipt posting', () => {
  it('credits the user the full amount and books the fee as our expense', () => {
    const posting = receipt(50_000_000n, 30_000n);
    expect(posting.lines).toEqual([
      { accountId: 'settlement', amountMinor: 49_970_000n },
      { accountId: 'fees', amountMinor: 30_000n },
      { accountId: 'salary', amountMinor: -50_000_000n },
    ]);
    expect(() => {
      assertBalancedPosting(posting);
    }).not.toThrow();
  });

  it('leaves out the fee line when there is no fee', () => {
    expect(receipt(1n, 0n).lines).toEqual([
      { accountId: 'settlement', amountMinor: 1n },
      { accountId: 'salary', amountMinor: -1n },
    ]);
  });

  it.each([
    ['a zero amount', 0n, 0n],
    ['a negative amount', -1n, 0n],
    ['a negative fee', 100n, -1n],
    ['a fee as large as the amount', 100n, 100n],
  ])('rejects %s', (_name, amount, fee) => {
    expect(() => receipt(amount, fee)).toThrow(RangeError);
  });
});
