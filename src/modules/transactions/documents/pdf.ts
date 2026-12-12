import { readFileSync } from 'node:fs';
import PDFDocument from 'pdfkit';

// Noto Sans covers ₦ and the Yoruba, Igbo and Hausa letters in names; the built-in PDF fonts do not.
// Read once at start-up (a missing font fails the boot, not a download).
const FONTS = {
  regular: readFileSync(new URL('../../../../assets/fonts/NotoSans-Regular.ttf', import.meta.url)),
  bold: readFileSync(new URL('../../../../assets/fonts/NotoSans-Bold.ttf', import.meta.url)),
};

/** Brand colours from the web app's design tokens (src/styles/tokens.css in paysplit-web). */
export const COLORS = {
  text: '#171918',
  muted: '#475467',
  primary: '#0b72c0',
  rule: '#e4e7ec',
  surface: '#f5f7fa',
};

export const PAGE_MARGIN = 40;

export type Pdf = PDFKit.PDFDocument;

/** An A4 document with PaySplit's fonts, and a promise of its bytes once `doc.end()` is called. */
export function createPdf(title: string): { doc: Pdf; bytes: Promise<Buffer> } {
  const doc = new PDFDocument({
    size: 'A4',
    margin: PAGE_MARGIN,
    bufferPages: true,
    info: { Title: title, Author: 'PaySplit', Creator: 'PaySplit' },
  });
  doc.registerFont('regular', FONTS.regular);
  doc.registerFont('bold', FONTS.bold);
  doc.font('regular').fillColor(COLORS.text);
  const bytes = new Promise<Buffer>((resolve, reject) => {
    const chunks: Buffer[] = [];
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    doc.on('end', () => {
      resolve(Buffer.concat(chunks));
    });
    doc.on('error', reject);
  });
  return { doc, bytes };
}

/** The brand line and document title at the top of the first page. */
export function drawHeader(doc: Pdf, title: string): void {
  doc
    .font('bold')
    .fontSize(16)
    .fillColor(COLORS.primary)
    .text('PaySplit', PAGE_MARGIN, PAGE_MARGIN);
  doc.moveDown(0.6);
  doc.font('bold').fontSize(20).fillColor(COLORS.text).text(title);
  doc.moveDown(0.8);
}

export function contentWidth(doc: Pdf): number {
  return doc.page.width - PAGE_MARGIN * 2;
}

/** Label on the left, value on the right, one row per pair, with a hairline between rows. */
export function drawDetails(doc: Pdf, rows: readonly (readonly [string, string])[]): void {
  const width = contentWidth(doc);
  const labelWidth = width * 0.38;
  const valueWidth = width - labelWidth;
  for (const [label, value] of rows) {
    const top = doc.y;
    doc.font('regular').fontSize(10);
    const height = Math.max(
      doc.heightOfString(label, { width: labelWidth }),
      doc.heightOfString(value, { width: valueWidth }),
    );
    doc.fillColor(COLORS.muted).text(label, PAGE_MARGIN, top, { width: labelWidth });
    doc.fillColor(COLORS.text).text(value, PAGE_MARGIN + labelWidth, top, {
      width: valueWidth,
      align: 'right',
    });
    const bottom = top + height + 8;
    doc
      .moveTo(PAGE_MARGIN, bottom)
      .lineTo(PAGE_MARGIN + width, bottom)
      .strokeColor(COLORS.rule)
      .lineWidth(0.5)
      .stroke();
    doc.y = bottom + 8;
  }
}

/** Small print under the content. */
export function drawNote(doc: Pdf, text: string): void {
  doc.moveDown(1);
  doc
    .font('regular')
    .fontSize(8)
    .fillColor(COLORS.muted)
    .text(text, PAGE_MARGIN, doc.y, { width: contentWidth(doc) });
}

/** "Page n of m" at the foot of every page; call once all content is drawn. */
export function drawPageNumbers(doc: Pdf): void {
  const { start, count } = doc.bufferedPageRange();
  for (let index = start; index < start + count; index += 1) {
    doc.switchToPage(index);
    // Writing inside the bottom margin would otherwise start a new page.
    const bottomMargin = doc.page.margins.bottom;
    doc.page.margins.bottom = 0;
    doc
      .font('regular')
      .fontSize(8)
      .fillColor(COLORS.muted)
      .text(`Page ${String(index + 1)} of ${String(count)}`, PAGE_MARGIN, doc.page.height - 28, {
        width: contentWidth(doc),
        align: 'right',
      });
    doc.page.margins.bottom = bottomMargin;
  }
}
