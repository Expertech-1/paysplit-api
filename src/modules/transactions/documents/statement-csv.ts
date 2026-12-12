import { minorToDecimal } from '../../../core/money/money.js';
import { formatLagosDateTime } from '../../../core/time/lagos.js';
import { TRANSACTION_STATUS_LABELS, TRANSACTION_TYPE_LABELS } from './labels.js';
import type { Statement, StatementLine } from './statement.js';

const HEADER = [
  'Date (WAT)',
  'Reference',
  'Type',
  'Description',
  'From',
  'To',
  'Status',
  'Money in',
  'Money out',
  'Moved between your accounts',
  'Balance',
  'Currency',
];

/** A spreadsheet cell, quoted (RFC 4180). */
function cell(value: string): string {
  return `"${value.replace(/"/g, '""')}"`;
}

/**
 * Text with a leading formula character neutralised, so names a user typed (wallets,
 * beneficiaries) never run as a formula when the file is opened (CSV injection). Amounts are
 * left alone so negative numbers stay numbers.
 */
function text(value: string): string {
  return /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
}

const amount = (minor: bigint) => (minor === 0n ? '' : minorToDecimal(minor));

function lineCells(line: StatementLine, currency: string): string[] {
  const { transaction, netMinor, balanceAfterMinor } = line;
  const moved = netMinor === 0n ? BigInt(transaction.amount.amountMinor) : 0n;
  return [
    formatLagosDateTime(new Date(transaction.createdAt)),
    transaction.id,
    TRANSACTION_TYPE_LABELS[transaction.type],
    text(transaction.description),
    text(transaction.source.name),
    text(transaction.destination.name),
    TRANSACTION_STATUS_LABELS[transaction.status],
    amount(netMinor > 0n ? netMinor : 0n),
    amount(netMinor < 0n ? -netMinor : 0n),
    amount(moved),
    minorToDecimal(balanceAfterMinor),
    currency,
  ];
}

function balanceRow(label: string, balanceMinor: bigint, currency: string): string[] {
  return ['', '', '', label, '', '', '', '', '', '', minorToDecimal(balanceMinor), currency];
}

/** The statement as CSV (RFC 4180, CRLF line ends, UTF-8 with a BOM so spreadsheets read ₦ names). */
export function renderStatementCsv(statement: Statement): string {
  const { currency, totals } = statement;
  const rows = [
    HEADER,
    balanceRow(`Opening balance on ${statement.from}`, totals.openingMinor, currency),
    ...statement.lines.map((line) => lineCells(line, currency)),
    balanceRow(`Closing balance on ${statement.to}`, totals.closingMinor, currency),
  ];
  return `\uFEFF${rows.map((row) => row.map(cell).join(',')).join('\r\n')}\r\n`;
}
