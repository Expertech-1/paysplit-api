import { sumMinor } from '../money/money.js';

export interface StatementTotals {
  openingMinor: bigint;
  moneyInMinor: bigint;
  moneyOutMinor: bigint;
  closingMinor: bigint;
}

/**
 * A statement's totals from its opening balance and what each transaction in the period did to
 * the user's money (positive in, negative out, zero for moves between their own accounts). The
 * closing balance always equals opening + in - out, so the statement reconciles by construction.
 */
export function statementTotals(
  openingMinor: bigint,
  netMinors: readonly bigint[],
): StatementTotals {
  const moneyInMinor = sumMinor(netMinors.filter((net) => net > 0n));
  const moneyOutMinor = -sumMinor(netMinors.filter((net) => net < 0n));
  return {
    openingMinor,
    moneyInMinor,
    moneyOutMinor,
    closingMinor: openingMinor + moneyInMinor - moneyOutMinor,
  };
}

/** The balance after each transaction, in order, starting from the opening balance. */
export function runningBalances(openingMinor: bigint, netMinors: readonly bigint[]): bigint[] {
  let balanceMinor = openingMinor;
  return netMinors.map((netMinor) => (balanceMinor += netMinor));
}
