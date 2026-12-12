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

/** An amount in major units as a plain decimal string, e.g. 2500050n → "25000.50". Two-decimal currencies only. */
export function minorToDecimal(amountMinor: bigint): string {
  const sign = amountMinor < 0n ? '-' : '';
  const absolute = amountMinor < 0n ? -amountMinor : amountMinor;
  return `${sign}${absolute / 100n}.${(absolute % 100n).toString().padStart(2, '0')}`;
}

/** Display text for an amount, e.g. 2500050n NGN → "₦25,000.50". Two-decimal currencies only. */
export function formatMinor(amountMinor: bigint, currency: CurrencyCode): string {
  assertCurrencyCode(currency);
  // A decimal string keeps full precision: Intl never sees a float.
  return new Intl.NumberFormat('en-NG', { style: 'currency', currency }).format(
    minorToDecimal(amountMinor) as Intl.StringNumericLiteral,
  );
}
