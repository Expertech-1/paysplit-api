import { formatMinor } from '../../../core/money/money.js';
import { formatLagosDateTime } from '../../../core/time/lagos.js';
import type { TransactionDto } from '../transactions.schemas.js';
import { TRANSACTION_STATUS_LABELS, TRANSACTION_TYPE_LABELS } from './labels.js';
import { COLORS, createPdf, drawDetails, drawHeader, drawNote, PAGE_MARGIN } from './pdf.js';

type Money = TransactionDto['amount'];
type Party = TransactionDto['source'];

const money = ({ amountMinor, currency }: Money) => formatMinor(BigInt(amountMinor), currency);
const party = ({ name, detail }: Party) => (detail ? `${name}, ${detail}` : name);

/** A receipt for one successful transaction (FR-23), drawn from its ledger-backed record. */
export function renderReceiptPdf(transaction: TransactionDto, generatedAt: Date): Promise<Buffer> {
  const { doc, bytes } = createPdf(`PaySplit receipt ${transaction.id}`);
  drawHeader(doc, 'Transaction receipt');

  doc.font('regular').fontSize(10).fillColor(COLORS.muted).text('Amount');
  doc.font('bold').fontSize(26).fillColor(COLORS.text).text(money(transaction.amount));
  doc
    .font('regular')
    .fontSize(10)
    .fillColor(COLORS.muted)
    .text(`Status: ${TRANSACTION_STATUS_LABELS[transaction.status]}`);
  doc.moveDown(1.2);

  const rows: [string, string][] = [
    ['Reference', transaction.id],
    ['Type', TRANSACTION_TYPE_LABELS[transaction.type]],
    ['Description', transaction.description],
    ['Date and time', `${formatLagosDateTime(new Date(transaction.createdAt))} (WAT)`],
    ['From', party(transaction.source)],
    ['To', party(transaction.destination)],
  ];
  if (transaction.split) rows.push(['Split rule', transaction.split.ruleName]);
  if (transaction.narration) rows.push(['Narration', transaction.narration]);
  if (transaction.providerReference) {
    rows.push(['Provider reference', transaction.providerReference]);
  }
  if (transaction.fee) rows.push(['Provider fee', `${money(transaction.fee)} (paid by PaySplit)`]);
  rows.push(['Status', TRANSACTION_STATUS_LABELS[transaction.status]]);
  drawDetails(doc, rows);

  drawNote(
    doc,
    `Generated ${formatLagosDateTime(generatedAt)} (WAT) from PaySplit's ledger. Keep the reference to ask about this transaction.`,
  );
  doc.x = PAGE_MARGIN;
  doc.end();
  return bytes;
}
