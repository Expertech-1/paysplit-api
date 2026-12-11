import { describe, expect, it } from 'vitest';
import { assertCurrencyCode, formatMinor, sumMinor } from '../../src/core/money/money.js';

describe('money', () => {
  it('sums bigint minor units exactly', () => {
    expect(sumMinor([])).toBe(0n);
    expect(sumMinor([10n, -3n, 9_007_199_254_740_993n])).toBe(9_007_199_254_741_000n);
  });

  it.each(['NGN', 'USD', 'GHS'])('accepts currency %s', (code) => {
    expect(() => {
      assertCurrencyCode(code);
    }).not.toThrow();
  });

  it.each(['ngn', 'NG', 'NGNN', '', '123'])('rejects currency "%s"', (code) => {
    expect(() => {
      assertCurrencyCode(code);
    }).toThrow(RangeError);
  });

  it.each([
    [2_500_050n, '₦25,000.50'],
    [5n, '₦0.05'],
    [0n, '₦0.00'],
    [-150n, '-₦1.50'],
    // Beyond Number.MAX_SAFE_INTEGER: a float would round this.
    [900_719_925_474_099_312n, '₦9,007,199,254,740,993.12'],
  ])('formats %s kobo as %s', (amount, text) => {
    expect(formatMinor(amount, 'NGN')).toBe(text);
  });
});
