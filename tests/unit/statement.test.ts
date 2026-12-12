import { describe, expect, it } from 'vitest';
import { runningBalances, statementTotals } from '../../src/core/ledger/statement.js';
import { minorToDecimal } from '../../src/core/money/money.js';

describe('statementTotals', () => {
  it('splits nets into money in and out, and reconciles the closing balance', () => {
    expect(statementTotals(1_000n, [50_000n, 0n, -5_000n, 5_000n, -20_000n])).toEqual({
      openingMinor: 1_000n,
      moneyInMinor: 55_000n,
      moneyOutMinor: 25_000n,
      closingMinor: 31_000n,
    });
  });

  it('keeps the opening balance when nothing happened', () => {
    expect(statementTotals(7n, [])).toEqual({
      openingMinor: 7n,
      moneyInMinor: 0n,
      moneyOutMinor: 0n,
      closingMinor: 7n,
    });
  });

  it('ignores moves between the user’s own accounts', () => {
    expect(statementTotals(0n, [0n, 0n]).closingMinor).toBe(0n);
  });
});

describe('minorToDecimal', () => {
  it.each([
    [0n, '0.00'],
    [5n, '0.05'],
    [2500050n, '25000.50'],
    [-123n, '-1.23'],
    [9_007_199_254_740_993n, '90071992547409.93'],
  ])('%s → %s', (minor, decimal) => {
    expect(minorToDecimal(minor)).toBe(decimal);
  });
});

describe('runningBalances', () => {
  it('gives the balance after each transaction, ending at the closing balance', () => {
    const nets = [50_000n, 0n, -5_000n];
    expect(runningBalances(1_000n, nets)).toEqual([51_000n, 51_000n, 46_000n]);
    expect(runningBalances(1_000n, nets).at(-1)).toBe(statementTotals(1_000n, nets).closingMinor);
    expect(runningBalances(1_000n, [])).toEqual([]);
  });
});
