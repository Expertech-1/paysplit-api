/** ISO 4217 code, e.g. "NGN". */
export type CurrencyCode = string;

const CURRENCY_PATTERN = /^[A-Z]{3}$/;

export function assertCurrencyCode(currency: string): asserts currency is CurrencyCode {
  if (!CURRENCY_PATTERN.test(currency)) {
    throw new RangeError(`Invalid currency code "${currency}"`);
  }
}

/** Sums minor-unit amounts. bigint only: money never touches floating point. */
export function sumMinor(amounts: readonly bigint[]): bigint {
  return amounts.reduce((total, amount) => total + amount, 0n);
}
