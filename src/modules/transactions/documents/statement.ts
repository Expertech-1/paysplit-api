import type { StatementTotals } from '../../../core/ledger/statement.js';
import type { TransactionSummaryDto } from '../transactions.schemas.js';

/** One transaction on a statement, with what it did to the user's money and the balance after. */
export interface StatementLine {
  transaction: TransactionSummaryDto;
  netMinor: bigint;
  balanceAfterMinor: bigint;
}

/**
 * An account statement (FR-22/23): the user's money (salary account and wallets together) over
 * a period of Lagos days. Totals and running balances come from the ledger and reconcile.
 */
export interface Statement {
  holder: { name: string; email: string };
  salaryAccount: { bankName: string; maskedAccountNumber: string } | null;
  currency: string;
  /** First and last day included, YYYY-MM-DD in Africa/Lagos. */
  from: string;
  to: string;
  generatedAt: Date;
  totals: StatementTotals;
  lines: StatementLine[];
}
