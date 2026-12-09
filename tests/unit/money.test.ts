import { describe, expect, it } from 'vitest';
import { assertCurrencyCode, sumMinor } from '../../src/core/money/money.js';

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
});
