// Quote math. Pure and deterministic: every money value is rounded to cents
// at the line level so the stored totals always add up to what the customer sees.

export interface QuoteItemInput {
  productId?: string | null;
  sku?: string | null;
  description?: string;
  quantity?: number;
  unitPrice?: number;
  discountPct?: number; // 0-100
  taxRate?: number; // 0-1 (0.2 = 20%)
  recurring?: string | null;
}

export interface QuoteLine extends Required<Omit<QuoteItemInput, 'productId' | 'sku' | 'recurring'>> {
  productId: string | null;
  sku: string | null;
  recurring: string | null;
  lineTotal: number; // after line discount, before quote discount and tax
}

export interface QuoteTotals {
  lines: QuoteLine[];
  subtotal: number; // sum of line totals
  discountTotal: number; // whole-quote discount amount
  taxTotal: number;
  total: number;
  recurringTotals: Record<string, number>; // e.g. { monthly: 500 }
}

export const cents = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

export function validateQuoteItems(items: unknown): string | null {
  if (!Array.isArray(items) || items.length === 0) return 'at least one line item is required';
  if (items.length > 200) return 'a quote can have at most 200 line items';
  for (const [i, raw] of items.entries()) {
    const it = raw as QuoteItemInput;
    const n = i + 1;
    if (!it || typeof it !== 'object') return `item ${n}: invalid`;
    if (!String(it.description ?? '').trim()) return `item ${n}: description is required`;
    const q = Number(it.quantity ?? 1);
    if (!Number.isFinite(q) || q <= 0) return `item ${n}: quantity must be greater than 0`;
    const p = Number(it.unitPrice ?? 0);
    if (!Number.isFinite(p) || p < 0) return `item ${n}: unitPrice must be 0 or more`;
    const d = Number(it.discountPct ?? 0);
    if (!Number.isFinite(d) || d < 0 || d > 100) return `item ${n}: discountPct must be 0 to 100`;
    const t = Number(it.taxRate ?? 0);
    if (!Number.isFinite(t) || t < 0 || t > 1) return `item ${n}: taxRate must be 0 to 1 (0.2 = 20%)`;
    if (it.recurring != null && !['monthly', 'quarterly', 'yearly'].includes(it.recurring)) {
      return `item ${n}: recurring must be monthly, quarterly or yearly`;
    }
  }
  return null;
}

/**
 * Line total = qty x price x (1 - line discount). The quote-level discount is
 * spread proportionally across lines before tax, so tax is charged on what the
 * customer actually pays.
 */
export function computeQuote(items: QuoteItemInput[], quoteDiscountPct = 0): QuoteTotals {
  const qd = Math.min(Math.max(Number(quoteDiscountPct) || 0, 0), 100) / 100;
  const lines: QuoteLine[] = items.map((it) => {
    const quantity = Number(it.quantity ?? 1);
    const unitPrice = Number(it.unitPrice ?? 0);
    const discountPct = Number(it.discountPct ?? 0);
    return {
      productId: it.productId ?? null,
      sku: it.sku ?? null,
      description: String(it.description ?? '').trim(),
      quantity,
      unitPrice,
      discountPct,
      taxRate: Number(it.taxRate ?? 0),
      recurring: it.recurring ?? null,
      lineTotal: cents(quantity * unitPrice * (1 - discountPct / 100)),
    };
  });
  const subtotal = cents(lines.reduce((s, l) => s + l.lineTotal, 0));
  const discountTotal = cents(subtotal * qd);
  const taxTotal = cents(lines.reduce((s, l) => s + cents(l.lineTotal * (1 - qd) * l.taxRate), 0));
  const total = cents(subtotal - discountTotal + taxTotal);
  const recurringTotals: Record<string, number> = {};
  for (const l of lines) {
    if (l.recurring) recurringTotals[l.recurring] = cents((recurringTotals[l.recurring] ?? 0) + l.lineTotal * (1 - qd));
  }
  return { lines, subtotal, discountTotal, taxTotal, total, recurringTotals };
}

export function formatMoney(n: number, currency: string): string {
  try {
    return new Intl.NumberFormat('en-US', { style: 'currency', currency }).format(n);
  } catch {
    return `${currency} ${n.toFixed(2)}`;
  }
}

// ── Price lists ───────────────────────────────────────────────

export interface PriceList {
  type: string; // fixed | percentage
  adjustment: number | null; // percentage lists: -10 = 10% off everything
}
export interface PriceListItem {
  productId: string | null; // null = applies to every product
  fixedPrice: number | null;
  percentageAdj: number | null;
  minQuantity: number;
}

/**
 * Unit price for a product on a price list. The most specific entry wins:
 * a product-specific entry beats an all-products entry, and within those the
 * highest quantity break that the quantity reaches. Falls back to the list's
 * own percentage adjustment, then to the base price.
 */
export function resolveUnitPrice(base: number, productId: string, quantity: number, list: PriceList | null, items: PriceListItem[] = []): number {
  if (!list) return cents(base);
  const eligible = items
    .filter((i) => (i.productId === productId || i.productId == null) && quantity >= (i.minQuantity || 1))
    .sort((a, b) => Number(b.productId != null) - Number(a.productId != null) || b.minQuantity - a.minQuantity);
  const hit = eligible[0];
  if (hit) {
    if (hit.fixedPrice != null) return cents(Number(hit.fixedPrice));
    if (hit.percentageAdj != null) return cents(base * (1 + Number(hit.percentageAdj) / 100));
  }
  if (list.type === 'percentage' && list.adjustment) return cents(base * (1 + Number(list.adjustment) / 100));
  return cents(base);
}
