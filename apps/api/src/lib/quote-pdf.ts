// Quote PDF. DejaVu Sans is embedded because the built-in PDF fonts cannot print
// currency signs such as the rupee, or Cyrillic, Greek and most accented names.
// Set PDF_FONT_PATH (and PDF_FONT_BOLD_PATH) to a TTF/OTF for other scripts, e.g. Chinese or Hindi.

import { createRequire } from 'node:module';
import PDFDocument from 'pdfkit';
import { formatMoney } from './quotes.js';

type Row = Record<string, unknown>;
export interface PdfItem extends Row { quantity: number; unitPrice: number; discountPct: number; taxRate: number; lineTotal: number }

const require = createRequire(import.meta.url);
const font = (env: string, file: string) => process.env[env] ?? require.resolve(`dejavu-fonts-ttf/ttf/${file}`);
const day = (d: unknown) => (d instanceof Date ? d.toISOString() : String(d ?? '')).slice(0, 10);

export function quotePdf(q: Row, items: PdfItem[]): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', margin: 48, bufferPages: true, info: { Title: `Quote ${String(q['number'])}`, Author: String(q['sellerName'] ?? '') } });
    const chunks: Buffer[] = [];
    doc.on('data', (b: Buffer) => chunks.push(b));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
    doc.registerFont('regular', font('PDF_FONT_PATH', 'DejaVuSans.ttf'));
    doc.registerFont('bold', process.env['PDF_FONT_BOLD_PATH'] ?? font('PDF_FONT_PATH', 'DejaVuSans-Bold.ttf'));

    const left = 48;
    const right = doc.page.width - 48;
    const width = right - left;
    const bottom = doc.page.height - 72;
    const cur = String(q['currency']);
    const m = (n: unknown) => formatMoney(Number(n ?? 0), cur);

    doc.font('regular').fontSize(10).fillColor('#555').text(String(q['sellerName'] ?? ''), left, 48);
    doc.moveDown(0.5).font('bold').fontSize(18).fillColor('#111').text(`Quote ${String(q['number'])}`, { width });
    if (q['title']) doc.font('regular').fontSize(12).text(String(q['title']), { width });
    doc.moveDown(0.5).font('regular').fontSize(9).fillColor('#555');
    doc.text(`Prepared for ${String(q['companyName'] ?? q['contactName'] ?? 'you')}${q['companyName'] && q['contactName'] ? ` (${String(q['contactName'])})` : ''}`, { width });
    doc.text(`Date ${day(q['sentAt'] ?? q['createdAt'])}${q['validUntil'] ? `    Valid until ${day(q['validUntil'])}` : ''}`, { width });
    doc.moveDown(1.2);

    const cols = [
      { h: 'Item', w: width - 330, a: 'left' as const },
      { h: 'Qty', w: 45, a: 'right' as const },
      { h: 'Price', w: 90, a: 'right' as const },
      { h: 'Disc.', w: 45, a: 'right' as const },
      { h: 'Tax', w: 50, a: 'right' as const },
      { h: 'Amount', w: 100, a: 'right' as const },
    ];
    const row = (cells: string[], bold = false) => {
      doc.font(bold ? 'bold' : 'regular').fontSize(9).fillColor(bold ? '#555' : '#111');
      const h = Math.max(...cells.map((t, i) => doc.heightOfString(t || ' ', { width: cols[i]!.w - 8 }))) + 10;
      if (!bold && doc.y + h > bottom) { doc.addPage(); row(cols.map((c) => c.h), true); doc.font('regular').fillColor('#111'); }
      const y = doc.y;
      let x = left;
      cells.forEach((t, i) => { doc.text(t, x + 4, y + 5, { width: cols[i]!.w - 8, align: cols[i]!.a }); x += cols[i]!.w; });
      doc.moveTo(left, y + h).lineTo(right, y + h).lineWidth(0.5).strokeColor('#ddd').stroke();
      doc.x = left;
      doc.y = y + h;
    };
    row(cols.map((c) => c.h), true);
    for (const i of items) {
      row([
        `${String(i['description'])}${i['recurring'] ? ` (${String(i['recurring'])})` : ''}`, String(i.quantity), m(i.unitPrice),
        i.discountPct ? `${i.discountPct}%` : '', i.taxRate ? `${Math.round(i.taxRate * 10000) / 100}%` : '', m(i.lineTotal),
      ]);
    }

    if (doc.y + 90 > bottom) doc.addPage();
    doc.moveDown(0.6);
    const total = (label: string, value: string, bold = false) => {
      const y = doc.y;
      doc.font(bold ? 'bold' : 'regular').fontSize(bold ? 11 : 9).fillColor('#111');
      doc.text(label, right - 300, y, { width: 180, align: 'right' }).text(value, right - 116, y, { width: 112, align: 'right' });
      doc.y = y + (bold ? 20 : 15);
    };
    total('Subtotal', m(q['subtotal']));
    if (Number(q['discountTotal'])) total(`Discount (${Number(q['discountPct'])}%)`, `-${m(q['discountTotal'])}`);
    if (Number(q['taxTotal'])) total('Tax', m(q['taxTotal']));
    total('Total', m(q['total']), true);

    const section = (title: string, body: string) => {
      if (doc.y + 50 > bottom) doc.addPage();
      doc.moveDown(1).font('bold').fontSize(10).fillColor('#111').text(title, left, doc.y, { width });
      doc.moveDown(0.3).font('regular').fontSize(9).fillColor('#444').text(body, { width });
    };
    if (q['notes']) section('Notes', String(q['notes']));
    if (q['terms']) section('Terms', String(q['terms']));
    if (q['status'] === 'accepted') section('Accepted', `Signed electronically by ${String(q['signerName'] ?? '')}${q['signerEmail'] ? ` (${String(q['signerEmail'])})` : ''} on ${day(q['acceptedAt'])}.`);

    const pages = doc.bufferedPageRange();
    for (let p = 0; p < pages.count; p++) {
      doc.switchToPage(p);
      doc.page.margins.bottom = 0; // otherwise writing the footer adds a page
      doc.font('regular').fontSize(8).fillColor('#888').text(`${String(q['number'])}    Page ${p + 1} of ${pages.count}`, left, doc.page.height - 40, { width, align: 'center', lineBreak: false });
    }
    doc.end();
  });
}
