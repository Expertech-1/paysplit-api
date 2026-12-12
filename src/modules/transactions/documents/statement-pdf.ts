import { formatMinor } from '../../../core/money/money.js';
import { formatLagosDateTime, formatLagosDay } from '../../../core/time/lagos.js';
import { TRANSACTION_STATUS_LABELS } from './labels.js';
import {
  COLORS,
  contentWidth,
  createPdf,
  drawDetails,
  drawHeader,
  drawNote,
  drawPageNumbers,
  PAGE_MARGIN,
  type Pdf,
} from './pdf.js';
import type { Statement, StatementLine } from './statement.js';

interface Column {
  title: string;
  width: number;
  align: 'left' | 'right';
}

const COLUMNS: Column[] = [
  { title: 'Date (WAT)', width: 72, align: 'left' },
  { title: 'Description', width: 178, align: 'left' },
  { title: 'Status', width: 60, align: 'left' },
  { title: 'Money in', width: 68, align: 'right' },
  { title: 'Money out', width: 68, align: 'right' },
  { title: 'Balance', width: 69, align: 'right' },
];
const CELL_PADDING = 6;
const FONT_SIZE = 8;

function drawRow(doc: Pdf, cells: readonly string[], options: { bold?: boolean } = {}): void {
  doc.font(options.bold ? 'bold' : 'regular').fontSize(FONT_SIZE);
  const heights = COLUMNS.map((column, index) =>
    doc.heightOfString(cells[index] ?? '', { width: column.width - CELL_PADDING }),
  );
  const height = Math.max(...heights) + CELL_PADDING * 2;
  if (doc.y + height > doc.page.height - PAGE_MARGIN) {
    doc.addPage();
    if (!options.bold) drawTableHeader(doc);
    doc.font(options.bold ? 'bold' : 'regular').fontSize(FONT_SIZE);
  }
  const top = doc.y;
  let x = PAGE_MARGIN;
  COLUMNS.forEach((column, index) => {
    doc
      .fillColor(options.bold ? COLORS.muted : COLORS.text)
      .text(cells[index] ?? '', x, top + CELL_PADDING, {
        width: column.width - CELL_PADDING,
        align: column.align,
      });
    x += column.width;
  });
  const bottom = top + height;
  doc
    .moveTo(PAGE_MARGIN, bottom)
    .lineTo(PAGE_MARGIN + contentWidth(doc), bottom)
    .strokeColor(COLORS.rule)
    .lineWidth(0.5)
    .stroke();
  doc.y = bottom;
}

function drawTableHeader(doc: Pdf): void {
  drawRow(
    doc,
    COLUMNS.map((column) => column.title),
    { bold: true },
  );
}

function lineCells(line: StatementLine, currency: string): string[] {
  const { transaction, netMinor, balanceAfterMinor } = line;
  const money = (minor: bigint) => formatMinor(minor, currency);
  const reference = `Ref ${transaction.id.slice(0, 8).toUpperCase()}`;
  const moved =
    netMinor === 0n
      ? `\n${money(BigInt(transaction.amount.amountMinor))} moved between your accounts`
      : '';
  return [
    formatLagosDateTime(new Date(transaction.createdAt)),
    `${transaction.description}\n${reference}${moved}`,
    TRANSACTION_STATUS_LABELS[transaction.status],
    netMinor > 0n ? money(netMinor) : '',
    netMinor < 0n ? money(-netMinor) : '',
    money(balanceAfterMinor),
  ];
}

/** The statement as a PDF: holder, period, reconciled totals, then every transaction. */
export function renderStatementPdf(statement: Statement): Promise<Buffer> {
  const { currency, totals } = statement;
  const money = (minor: bigint) => formatMinor(minor, currency);
  const period = `${formatLagosDay(statement.from)} to ${formatLagosDay(statement.to)}`;
  const { doc, bytes } = createPdf(`PaySplit statement ${statement.from} to ${statement.to}`);
  drawHeader(doc, 'Account statement');

  drawDetails(doc, [
    ['Name', statement.holder.name],
    ['Email', statement.holder.email],
    [
      'Salary account',
      statement.salaryAccount
        ? `${statement.salaryAccount.bankName} ${statement.salaryAccount.maskedAccountNumber}`
        : 'Not opened yet',
    ],
    ['Period', period],
    ['Opening balance', money(totals.openingMinor)],
    ['Money in', money(totals.moneyInMinor)],
    ['Money out', money(totals.moneyOutMinor)],
    ['Closing balance', money(totals.closingMinor)],
  ]);
  doc.moveDown(1);

  drawTableHeader(doc);
  if (statement.lines.length === 0) {
    doc.moveDown(0.8);
    doc
      .font('regular')
      .fontSize(10)
      .fillColor(COLORS.muted)
      .text('No transactions in this period.', PAGE_MARGIN, doc.y);
  }
  for (const line of statement.lines) drawRow(doc, lineCells(line, currency));

  drawNote(
    doc,
    `Balances are your salary account and wallets together. Pending transfers count as money out until they fail, when the money comes back. Generated ${formatLagosDateTime(statement.generatedAt)} (WAT) from PaySplit's ledger.`,
  );
  drawPageNumbers(doc);
  doc.end();
  return bytes;
}
