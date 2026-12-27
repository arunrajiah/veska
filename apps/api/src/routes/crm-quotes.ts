// Quotes (CPQ): build priced quotes on deals from the product catalog, send
// them, and let the customer accept (typed-name e-signature) or decline on a
// public page. Accepting wins the deal, syncs its value and drafts an invoice.
//
// Session API: /api/v1/crm-quotes. Public page: /forms/q/:token.

import { Hono, type Context } from 'hono';
import { sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { sharedDb, sharedQueueService } from '../shared.js';
import type { TenantContext } from '../middleware/tenant-context.js';
import { handleRouteError } from '../lib/api-error.js';
import { computeQuote, validateQuoteItems, formatMoney, resolveUnitPrice, type QuoteItemInput, type PriceList, type PriceListItem } from '../lib/quotes.js';
import { quotePdf } from '../lib/quote-pdf.js';
import { emailHtml } from '../lib/sequences.js';
import { sendEmail } from '../workers/email-worker.js';

export const crmQuotesRouter = new Hono<{ Variables: TenantContext }>();
export const publicQuotesRouter = new Hono();

type Row = Record<string, unknown>;
type C = Context<{ Variables: TenantContext }>;
const rowsOf = (r: unknown): Row[] => ((r as { rows?: Row[] }).rows ?? (r as Row[])) ?? [];
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const wrap = (label: string, fn: (c: C) => Promise<Response>) => async (c: C) => {
  try {
    return await fn(c);
  } catch (err) {
    return handleRouteError(c, err, label);
  }
};

async function body(c: Context): Promise<Row> {
  try {
    const b = await c.req.json<Row>();
    return b && typeof b === 'object' ? b : {};
  } catch {
    return {};
  }
}

const publicBase = () => (process.env['PUBLIC_API_URL'] ?? process.env['API_URL'] ?? 'http://localhost:3001').replace(/\/+$/, '');
export const quotePublicUrl = (token: string) => `${publicBase()}/forms/q/${token}`;

async function triggerWorkflow(tenantId: string, workflowName: string, context: Row) {
  try {
    await (sharedQueueService.enqueue as (n: string, p: Row) => Promise<unknown>)('workflow.trigger', { tenantId, workflowName, context });
  } catch {
    // best effort
  }
}

async function activity(tenantId: string, a: { type: string; subject: string; body?: string | null; contactId?: unknown; dealId?: unknown; ownerId?: unknown; metadata?: Row }) {
  await sharedDb.execute(sql`
    INSERT INTO "crmActivities" ("tenantId", type, subject, body, "contactId", "dealId", "ownerId", "completedAt", metadata)
    VALUES (${tenantId}, ${a.type}, ${a.subject}, ${a.body ?? null}, ${(a.contactId as string) ?? null}, ${(a.dealId as string) ?? null},
      ${(a.ownerId as string) ?? null}, now(), ${JSON.stringify(a.metadata ?? {})}::jsonb)
  `);
}

// ── Reads ─────────────────────────────────────────────────────

const QUOTE_SELECT = sql`
  SELECT q.*, d.title AS "dealTitle", ct.name AS "contactName", ct.email AS "contactEmail",
    COALESCE(co.name, ct.company) AS "companyName"
  FROM "crmQuotes" q
  LEFT JOIN "crmDeals" d ON d.id = q."dealId"
  LEFT JOIN "crmContacts" ct ON ct.id = q."contactId"
  LEFT JOIN "crmCompanies" co ON co.id = q."companyId"
`;

type Money = { subtotal: number; discountPct: number; discountTotal: number; taxTotal: number; total: number };
const money = (r: Row): Row & Money => ({
  ...r,
  subtotal: Number(r['subtotal'] ?? 0),
  discountPct: Number(r['discountPct'] ?? 0),
  discountTotal: Number(r['discountTotal'] ?? 0),
  taxTotal: Number(r['taxTotal'] ?? 0),
  total: Number(r['total'] ?? 0),
});

async function loadItems(quoteId: string) {
  type Item = Row & { quantity: number; unitPrice: number; discountPct: number; taxRate: number; lineTotal: number };
  return rowsOf(await sharedDb.execute(sql`SELECT * FROM "crmQuoteItems" WHERE "quoteId" = ${quoteId} ORDER BY position`)).map((i): Item => ({
    ...i,
    quantity: Number(i['quantity']),
    unitPrice: Number(i['unitPrice']),
    discountPct: Number(i['discountPct']),
    taxRate: Number(i['taxRate']),
    lineTotal: Number(i['lineTotal']),
  }));
}

async function getQuote(tenantId: string, id: string) {
  const q = rowsOf(await sharedDb.execute(sql`${QUOTE_SELECT} WHERE q."tenantId" = ${tenantId} AND q.id = ${id}`))[0];
  if (!q) return null;
  const out: Row & Money & { items: Awaited<ReturnType<typeof loadItems>>; publicUrl: string } = {
    ...money(q), items: await loadItems(id), publicUrl: quotePublicUrl(String(q['publicToken'])),
  };
  return out;
}

crmQuotesRouter.get('/', wrap('GET /crm-quotes', async (c) => {
  const { tenantId } = c.get('tenantCtx');
  const dealId = c.req.query('dealId') ?? null;
  const status = c.req.query('status') ?? null;
  const result = await sharedDb.execute(sql`${QUOTE_SELECT}
    WHERE q."tenantId" = ${tenantId}
      AND (${dealId}::text IS NULL OR q."dealId" = ${dealId})
      AND (${status}::text IS NULL OR q.status = ${status})
    ORDER BY q."createdAt" DESC LIMIT 500
  `);
  return c.json(rowsOf(result).map(money));
}));

// Catalog picker: products with their list price, plus the tenant's tax rates.
crmQuotesRouter.get('/catalog', wrap('GET /crm-quotes/catalog', async (c) => {
  const { tenantId } = c.get('tenantCtx');
  const q = c.req.query('q');
  const like = q ? `%${q}%` : null;
  const [products, taxRates] = await Promise.all([
    sharedDb.execute(sql`
      SELECT id::text AS id, data->>'name' AS name, data->>'sku' AS sku, data->>'description' AS description,
        COALESCE(NULLIF(data->>'unit_price', '')::numeric, 0)::float AS "unitPrice"
      FROM "entityRecords"
      WHERE "tenantId"::text = ${tenantId} AND "entityType" = 'Product' AND "deletedAt" IS NULL
        AND (${like}::text IS NULL OR data->>'name' ILIKE ${like} OR data->>'sku' ILIKE ${like})
      ORDER BY data->>'name' LIMIT 100
    `),
    sharedDb.execute(sql`
      SELECT id, name, rate::float AS rate, "isDefault" FROM "taxRates"
      WHERE "tenantId" = ${tenantId} AND status = 'active' ORDER BY "isDefault" DESC, name
    `),
  ]);
  const dealId = c.req.query('dealId') ?? null;
  const companyId = dealId
    ? ((rowsOf(await sharedDb.execute(sql`SELECT "companyId" FROM "crmDeals" WHERE id = ${dealId} AND "tenantId" = ${tenantId}`))[0]?.['companyId'] as string) ?? null)
    : (c.req.query('companyId') ?? null);
  const pl = await pickPriceList(tenantId, c.req.query('priceListId') ?? null, companyId);
  const list = rowsOf(products).map((p) => ({
    ...p,
    listPrice: Number(p['unitPrice']),
    unitPrice: resolveUnitPrice(Number(p['unitPrice']), String(p['id']), 1, pl?.list ?? null, pl?.items),
  }));
  return c.json({ products: list, taxRates: rowsOf(taxRates), priceList: pl ? { id: pl.id, name: pl.name } : null });
}));

crmQuotesRouter.get('/:id', wrap('GET /crm-quotes/:id', async (c) => {
  const q = await getQuote(c.get('tenantCtx').tenantId, c.req.param('id')!);
  return q ? c.json(q) : c.json({ error: 'Not found' }, 404);
}));

const pdfResponse = (c: Context, number: unknown, pdf: Buffer) =>
  c.body(new Uint8Array(pdf), 200, {
    'Content-Type': 'application/pdf',
    'Content-Disposition': `inline; filename="${String(number).replace(/[^\w.-]/g, '_')}.pdf"`,
    'Cache-Control': 'private, no-store',
  });

/** The quote with seller details, as the customer sees it. */
async function renderPdf(token: string) {
  const q = await publicQuote(token);
  return q ? { number: q['number'], pdf: await quotePdf(q, await loadItems(String(q['id']))) } : null;
}

crmQuotesRouter.get('/:id/pdf', wrap('GET /crm-quotes/:id/pdf', async (c) => {
  const q = await getQuote(c.get('tenantCtx').tenantId, c.req.param('id')!);
  const r = q && (await renderPdf(String(q['publicToken'])));
  return r ? pdfResponse(c, r.number, r.pdf) : c.json({ error: 'Not found' }, 404);
}));

// ── Price lists ───────────────────────────────────────────────

/** Price list for a quote: explicit, else the company's, else the tenant default that is in date. */
async function pickPriceList(tenantId: string, explicit: string | null, companyId: string | null) {
  const r = rowsOf(await sharedDb.execute(sql`
    SELECT pl.* FROM "priceLists" pl
    WHERE pl."tenantId" = ${tenantId} AND pl.status = 'active'
      AND (pl."startDate" IS NULL OR pl."startDate" <= CURRENT_DATE) AND (pl."endDate" IS NULL OR pl."endDate" >= CURRENT_DATE)
      AND (
        (${explicit}::text IS NOT NULL AND pl.id = ${explicit})
        OR (${explicit}::text IS NULL AND pl.id = (SELECT "priceListId" FROM "crmCompanies" WHERE id = ${companyId} AND "tenantId" = ${tenantId}))
        OR (${explicit}::text IS NULL AND pl."isDefault")
      )
    ORDER BY (pl.id = ${explicit ?? ''}) DESC,
      (pl.id = (SELECT "priceListId" FROM "crmCompanies" WHERE id = ${companyId} AND "tenantId" = ${tenantId})) DESC NULLS LAST
    LIMIT 1
  `))[0];
  if (!r) return null;
  const items = rowsOf(await sharedDb.execute(sql`
    SELECT "productId", "fixedPrice", "percentageAdj", "minQuantity" FROM "priceListItems"
    WHERE "priceListId" = ${r['id'] as string} AND "tenantId" = ${tenantId} AND "variantId" IS NULL
  `)).map((i): PriceListItem => ({
    productId: (i['productId'] as string) ?? null,
    fixedPrice: i['fixedPrice'] != null ? Number(i['fixedPrice']) : null,
    percentageAdj: i['percentageAdj'] != null ? Number(i['percentageAdj']) : null,
    minQuantity: Number(i['minQuantity'] ?? 1),
  }));
  return { id: String(r['id']), name: String(r['name']), list: { type: String(r['type']), adjustment: r['adjustment'] != null ? Number(r['adjustment']) : null } as PriceList, items };
}

async function basePrices(tenantId: string, productIds: string[]) {
  if (!productIds.length) return new Map<string, number>();
  const rows = rowsOf(await sharedDb.execute(sql`
    SELECT id::text AS id, COALESCE(NULLIF(data->>'unit_price', '')::numeric, 0)::float AS price FROM "entityRecords"
    WHERE "tenantId"::text = ${tenantId} AND "entityType" = 'Product'
      AND id::text IN (SELECT jsonb_array_elements_text(${JSON.stringify(productIds)}::jsonb))
  `));
  return new Map(rows.map((r) => [String(r['id']), Number(r['price'])]));
}

/** Fill in unit prices for catalog items that did not set one, using the price list. */
async function priceItems(tenantId: string, items: QuoteItemInput[], pl: Awaited<ReturnType<typeof pickPriceList>>) {
  const need = items.filter((i) => i.productId && i.unitPrice === undefined).map((i) => String(i.productId));
  const base = await basePrices(tenantId, need);
  return items.map((i) => {
    if (!i.productId || i.unitPrice !== undefined) return i;
    const b = base.get(String(i.productId)) ?? 0;
    return { ...i, unitPrice: resolveUnitPrice(b, String(i.productId), Number(i.quantity ?? 1), pl?.list ?? null, pl?.items) };
  });
}

// ── Writes ────────────────────────────────────────────────────

async function writeItems(tenantId: string, quoteId: string, items: QuoteItemInput[], discountPct: number) {
  const t = computeQuote(items, discountPct);
  await sharedDb.execute(sql`DELETE FROM "crmQuoteItems" WHERE "quoteId" = ${quoteId} AND "tenantId" = ${tenantId}`);
  await sharedDb.execute(sql`
    INSERT INTO "crmQuoteItems" ("tenantId", "quoteId", position, "productId", sku, description, quantity, "unitPrice", "discountPct", "taxRate", "lineTotal", recurring)
    SELECT ${tenantId}, ${quoteId}, (ord - 1)::int, x->>'productId', x->>'sku', x->>'description', (x->>'quantity')::numeric,
      (x->>'unitPrice')::numeric, (x->>'discountPct')::numeric, (x->>'taxRate')::numeric, (x->>'lineTotal')::numeric, x->>'recurring'
    FROM jsonb_array_elements(${JSON.stringify(t.lines)}::jsonb) WITH ORDINALITY AS a(x, ord)
  `);
  await sharedDb.execute(sql`
    UPDATE "crmQuotes" SET subtotal = ${t.subtotal}, "discountTotal" = ${t.discountTotal}, "taxTotal" = ${t.taxTotal},
      total = ${t.total}, "discountPct" = ${discountPct}, "updatedAt" = now()
    WHERE id = ${quoteId} AND "tenantId" = ${tenantId}
  `);
}

function validateHeader(b: Row): string | null {
  const d = b['discountPct'];
  if (d !== undefined && (typeof d !== 'number' || d < 0 || d > 100)) return 'discountPct must be 0 to 100';
  const v = b['validUntil'];
  if (v != null && (typeof v !== 'string' || Number.isNaN(Date.parse(v)))) return 'validUntil must be a date';
  if (b['currency'] !== undefined && !/^[A-Z]{3}$/.test(String(b['currency']))) return 'currency must be a 3-letter code';
  return null;
}

type Result = { status: 200 | 201 | 400 | 404; json: unknown };

async function createQuote(tenantId: string, identityId: string, b: Row): Promise<Result> {
  const err = validateQuoteItems(b['items']) ?? validateHeader(b);
  if (err) return { status: 400, json: { error: err } };
  const dealId = typeof b['dealId'] === 'string' ? b['dealId'] : null;
  const deal = dealId
    ? rowsOf(await sharedDb.execute(sql`SELECT * FROM "crmDeals" WHERE id = ${dealId} AND "tenantId" = ${tenantId}`))[0]
    : undefined;
  if (dealId && !deal) return { status: 404, json: { error: 'Deal not found' } };
  const contactId = (typeof b['contactId'] === 'string' ? b['contactId'] : (deal?.['contactId'] as string | null)) ?? null;
  if (!dealId && !contactId) return { status: 400, json: { error: 'dealId or contactId is required' } };
  const contact = contactId
    ? rowsOf(await sharedDb.execute(sql`SELECT id, "companyId" FROM "crmContacts" WHERE id = ${contactId} AND "tenantId" = ${tenantId}`))[0]
    : undefined;
  if (contactId && !contact) return { status: 404, json: { error: 'Contact not found' } };
  const companyId = (deal?.['companyId'] as string | null) ?? (contact?.['companyId'] as string | null) ?? null;
  const validUntil = (b['validUntil'] as string | undefined) ?? new Date(Date.now() + 30 * 86_400_000).toISOString().slice(0, 10);
  const pl = await pickPriceList(tenantId, typeof b['priceListId'] === 'string' ? b['priceListId'] : null, companyId);
  if (typeof b['priceListId'] === 'string' && !pl) return { status: 404, json: { error: 'Price list not found or not active' } };
  const items = await priceItems(tenantId, b['items'] as QuoteItemInput[], pl);

  let id: string | undefined;
  for (let attempt = 0; attempt < 3 && !id; attempt++) {
    try {
      id = String(rowsOf(await sharedDb.execute(sql`
        INSERT INTO "crmQuotes" ("tenantId", number, title, "dealId", "contactId", "companyId", currency, "validUntil", notes, terms, "createdBy", "priceListId")
        VALUES (${tenantId},
          'Q-' || to_char(now(), 'YYYY') || '-' || lpad(((SELECT count(*) FROM "crmQuotes" WHERE "tenantId" = ${tenantId}) + 1 + ${attempt})::text, 4, '0'),
          ${(b['title'] as string) ?? (deal?.['title'] as string) ?? null}, ${dealId}, ${contactId}, ${companyId},
          ${(b['currency'] as string) ?? (deal?.['currency'] as string) ?? 'USD'}, ${validUntil}::date,
          ${(b['notes'] as string) ?? null}, ${(b['terms'] as string) ?? null}, ${identityId}, ${pl?.id ?? null})
        RETURNING id
      `))[0]!['id']);
    } catch (e) {
      if (!String((e as Error).message).includes('duplicate key') || attempt === 2) throw e;
    }
  }
  await writeItems(tenantId, id!, items, Number(b['discountPct'] ?? 0));
  return { status: 201, json: await getQuote(tenantId, id!) };
}

crmQuotesRouter.post('/', wrap('POST /crm-quotes', async (c) => {
  const { tenantId, identityId } = c.get('tenantCtx');
  const r = await createQuote(tenantId, identityId, await body(c));
  return c.json(r.json, r.status);
}));

crmQuotesRouter.patch('/:id', wrap('PATCH /crm-quotes/:id', async (c) => {
  const { tenantId } = c.get('tenantCtx');
  const id = c.req.param('id')!;
  const b = await body(c);
  const err = (b['items'] !== undefined ? validateQuoteItems(b['items']) : null) ?? validateHeader(b);
  if (err) return c.json({ error: err }, 400);
  const q = rowsOf(await sharedDb.execute(sql`SELECT status, "discountPct" FROM "crmQuotes" WHERE id = ${id} AND "tenantId" = ${tenantId}`))[0];
  if (!q) return c.json({ error: 'Not found' }, 404);
  if (q['status'] !== 'draft') return c.json({ error: 'Only draft quotes can be edited. Duplicate it to make a revision.' }, 409);
  await sharedDb.execute(sql`
    UPDATE "crmQuotes" SET
      title = COALESCE(${(b['title'] as string) ?? null}, title),
      currency = COALESCE(${(b['currency'] as string) ?? null}, currency),
      "validUntil" = COALESCE(${(b['validUntil'] as string) ?? null}::date, "validUntil"),
      notes = COALESCE(${(b['notes'] as string) ?? null}, notes),
      terms = COALESCE(${(b['terms'] as string) ?? null}, terms),
      "updatedAt" = now()
    WHERE id = ${id} AND "tenantId" = ${tenantId}
  `);
  if (b['items'] !== undefined || b['discountPct'] !== undefined) {
    const items = (b['items'] as QuoteItemInput[] | undefined) ?? (await loadItems(id));
    await writeItems(tenantId, id, items, Number(b['discountPct'] ?? q['discountPct'] ?? 0));
  }
  return c.json(await getQuote(tenantId, id));
}));

crmQuotesRouter.delete('/:id', wrap('DELETE /crm-quotes/:id', async (c) => {
  const { tenantId } = c.get('tenantCtx');
  const r = rowsOf(await sharedDb.execute(sql`
    DELETE FROM "crmQuotes" WHERE id = ${c.req.param('id')!} AND "tenantId" = ${tenantId} AND status = 'draft' RETURNING id
  `))[0];
  return r ? c.json({ ok: true }) : c.json({ error: 'Not found, or not a draft (sent quotes are kept for the record)' }, 404);
}));

crmQuotesRouter.post('/:id/duplicate', wrap('POST /crm-quotes/:id/duplicate', async (c) => {
  const { tenantId } = c.get('tenantCtx');
  const src = await getQuote(tenantId, c.req.param('id')!);
  if (!src) return c.json({ error: 'Not found' }, 404);
  const r = await createQuote(tenantId, c.get('tenantCtx').identityId, {
    dealId: src['dealId'] ?? undefined, contactId: src['contactId'] ?? undefined, title: src['title'] ?? undefined,
    currency: src['currency'], notes: src['notes'] ?? undefined, terms: src['terms'] ?? undefined, discountPct: src.discountPct,
    items: src.items.map((i) => ({ productId: i['productId'], sku: i['sku'], description: i['description'], quantity: i.quantity, unitPrice: i.unitPrice, discountPct: i.discountPct, taxRate: i.taxRate, recurring: i['recurring'] })),
  });
  return c.json(r.json, r.status);
}));

crmQuotesRouter.post('/:id/send', wrap('POST /crm-quotes/:id/send', async (c) => {
  const { tenantId, identityId } = c.get('tenantCtx');
  const q = await getQuote(tenantId, c.req.param('id')!);
  if (!q) return c.json({ error: 'Not found' }, 404);
  if (q['status'] === 'accepted' || q['status'] === 'declined') return c.json({ error: `Quote is already ${String(q['status'])}` }, 409);
  const b = await body(c);
  const to = String(b['to'] ?? q['contactEmail'] ?? '').trim().toLowerCase();
  if (!EMAIL_RE.test(to)) return c.json({ error: 'No valid recipient email. Add one to the contact or pass "to".' }, 400);
  const currency = String(q['currency']);
  const subject = `Quote ${String(q['number'])}${q['title'] ? `: ${String(q['title'])}` : ''}`;
  const text = `Hi ${String(q['contactName'] ?? '').split(/\s+/)[0] || 'there'},\n\nPlease find your quote for ${formatMoney(q.total, currency)} here:\n${String(q.publicUrl)}\n\nYou can review it and accept online.${q['validUntil'] ? ` It is valid until ${String(q['validUntil']).slice(0, 10)}.` : ''}`;
  const trackingId = randomUUID();
  const pdf = await renderPdf(String(q['publicToken']));
  const mail = pdf ? { attachments: [{ filename: `${String(q['number'])}.pdf`, content: pdf.pdf, contentType: 'application/pdf' }] } : {};
  const delivery = q['contactId']
    ? await sendEmail(tenantId, to, subject, emailHtml(text, String(q['contactId']), trackingId), 'crm.quote_sent', mail)
    : await sendEmail(tenantId, to, subject, text.replace(/\n/g, '<br>'), 'crm.quote_sent', mail);
  if (delivery === 'skipped') return c.json({ error: 'Email is not set up. Add SMTP details in Settings, or copy the customer link instead.' }, 409);
  if (delivery === 'failed') return c.json({ error: 'Email delivery failed. Check SMTP settings and the email log.' }, 502);
  await sharedDb.execute(sql`
    UPDATE "crmQuotes" SET status = CASE WHEN status = 'draft' THEN 'sent' ELSE status END, "sentAt" = now(), "updatedAt" = now()
    WHERE id = ${String(q['id'])} AND "tenantId" = ${tenantId}
  `);
  await activity(tenantId, {
    type: 'email', subject, body: text, contactId: q['contactId'], dealId: q['dealId'], ownerId: identityId,
    metadata: { direction: 'outbound', quoteId: q['id'], delivery, trackingId, opens: 0, clicks: 0 },
  });
  return c.json({ ...(await getQuote(tenantId, String(q['id']))), delivery });
}));

// Record a quote accepted outside Veska (e.g. signed on paper).
crmQuotesRouter.post('/:id/mark-accepted', wrap('POST /crm-quotes/:id/mark-accepted', async (c) => {
  const { tenantId, identityId } = c.get('tenantCtx');
  const b = await body(c);
  const signerName = String(b['signerName'] ?? '').trim();
  if (!signerName) return c.json({ error: 'signerName is required' }, 400);
  const q = rowsOf(await sharedDb.execute(sql`SELECT * FROM "crmQuotes" WHERE id = ${c.req.param('id')!} AND "tenantId" = ${tenantId}`))[0];
  if (!q) return c.json({ error: 'Not found' }, 404);
  const r = await acceptQuote(q, { signerName, signerEmail: (b['signerEmail'] as string) ?? null, ip: 'recorded by user', actorId: identityId });
  if ('error' in r) return c.json({ error: r.error }, 409);
  return c.json(await getQuote(tenantId, String(q['id'])));
}));

// ── Acceptance: win the deal and draft the invoice ────────────

export async function acceptQuote(
  q: Row,
  signer: { signerName: string; signerEmail: string | null; ip: string; actorId?: string | null },
): Promise<{ ok: true; invoiceId: string } | { error: string }> {
  const tenantId = String(q['tenantId']);
  if (q['status'] === 'accepted') return { error: 'This quote has already been accepted' };
  if (q['status'] === 'declined') return { error: 'This quote was declined' };
  if (q['validUntil'] && String(q['validUntil']).slice(0, 10) < new Date().toISOString().slice(0, 10)) {
    return { error: 'This quote has expired' };
  }
  const items = await loadItems(String(q['id']));
  const party = rowsOf(await sharedDb.execute(sql`
    SELECT ct.name AS "contactName", ct.email, COALESCE(co.name, ct.company) AS "companyName"
    FROM (SELECT 1) x LEFT JOIN "crmContacts" ct ON ct.id = ${(q['contactId'] as string) ?? null}
    LEFT JOIN "crmCompanies" co ON co.id = ${(q['companyId'] as string) ?? null}
  `))[0] ?? {};
  const invoiceId = randomUUID();
  const qd = Number(q['discountPct'] ?? 0) / 100;
  const today = new Date().toISOString().slice(0, 10);
  const invoiceData = {
    number: `INV-${String(q['number']).replace(/^Q-/, '')}`,
    customer_id: (q['companyId'] as string) ?? (q['contactId'] as string) ?? 'unknown',
    customer_name: party['companyName'] ?? party['contactName'] ?? signer.signerName,
    customer_email: party['email'] ?? signer.signerEmail ?? null,
    issue_date: today,
    due_date: new Date(Date.now() + 30 * 86_400_000).toISOString().slice(0, 10),
    currency: q['currency'],
    // Unit prices are net of line and quote discounts so qty x price = what is billed before tax.
    line_items: items.map((i) => ({
      description: String(i['description']),
      quantity: i.quantity,
      unit_price: Math.round(i.unitPrice * (1 - i.discountPct / 100) * (1 - qd) * 100) / 100,
      tax_rate: i.taxRate,
    })),
    subtotal: Number(q['subtotal']) - Number(q['discountTotal']),
    tax_total: Number(q['taxTotal']),
    total: Number(q['total']),
    status: 'draft',
    quote_id: q['id'],
    deal_id: q['dealId'] ?? null,
    notes: `Created from accepted quote ${String(q['number'])}`,
  };

  const won = await sharedDb.transaction(async (tx) => {
    const t = tx as unknown as typeof sharedDb;
    // Guard against double acceptance from two tabs.
    const upd = rowsOf(await t.execute(sql`
      UPDATE "crmQuotes" SET status = 'accepted', "acceptedAt" = now(), "signerName" = ${signer.signerName},
        "signerEmail" = ${signer.signerEmail}, "signerIp" = ${signer.ip}, "invoiceId" = ${invoiceId}, "updatedAt" = now()
      WHERE id = ${q['id'] as string} AND status NOT IN ('accepted', 'declined') RETURNING id
    `));
    if (!upd.length) return false;
    // entityRecords is under row-level security; scope this transaction to the tenant.
    await t.execute(sql`SELECT set_config('app.tenant_id', ${tenantId}, true)`);
    await t.execute(sql`
      INSERT INTO "entityRecords" (id, "tenantId", "entityType", data)
      VALUES (${invoiceId}::uuid, ${tenantId}::uuid, 'Invoice', ${JSON.stringify(invoiceData)}::jsonb)
    `);
    if (q['dealId']) {
      await t.execute(sql`
        UPDATE "crmDeals" SET status = 'won', value = ${Number(q['total']) - Number(q['taxTotal'])}, "lostReason" = NULL,
          "closedAt" = COALESCE("closedAt", now()), "updatedAt" = now()
        WHERE id = ${q['dealId'] as string} AND "tenantId" = ${tenantId} AND status <> 'won'
      `);
    }
    return true;
  });
  if (!won) return { error: 'This quote has already been accepted or declined' };

  await activity(tenantId, {
    type: 'stage_change', subject: `Quote ${String(q['number'])} accepted by ${signer.signerName}`,
    contactId: q['contactId'], dealId: q['dealId'], ownerId: signer.actorId ?? q['createdBy'],
    metadata: { quoteId: q['id'], invoiceId, status: 'won', signerEmail: signer.signerEmail },
  });
  await triggerWorkflow(tenantId, 'quote_accepted', { quoteId: q['id'], dealId: q['dealId'], invoiceId });
  if (q['dealId']) await triggerWorkflow(tenantId, 'deal_won', { dealId: q['dealId'] });
  return { ok: true, invoiceId };
}

// ── Public quote page ─────────────────────────────────────────

const esc = (s: unknown) =>
  String(s ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]!);

async function publicQuote(token: string) {
  if (!/^[a-f0-9]{32,64}$/.test(token)) return null;
  return rowsOf(await sharedDb.execute(sql`
    SELECT q.*, ct.name AS "contactName", COALESCE(co.name, ct.company) AS "companyName",
      COALESCE(ts."companyName", t.name) AS "sellerName"
    FROM "crmQuotes" q
    LEFT JOIN "crmContacts" ct ON ct.id = q."contactId"
    LEFT JOIN "crmCompanies" co ON co.id = q."companyId"
    LEFT JOIN "tenantSettings" ts ON ts."tenantId" = q."tenantId"
    LEFT JOIN tenants t ON t.id::text = q."tenantId"
    WHERE q."publicToken" = ${token}
  `))[0];
}

function renderQuote(q: Row, items: Awaited<ReturnType<typeof loadItems>>, notice?: string) {
  const cur = String(q['currency']);
  const m = (n: unknown) => esc(formatMoney(Number(n ?? 0), cur));
  const expired = q['validUntil'] && String(q['validUntil']).slice(0, 10) < new Date().toISOString().slice(0, 10);
  const open = !['accepted', 'declined'].includes(String(q['status'])) && !expired;
  const rows = items.map((i) => `<tr><td>${esc(i['description'])}${i['recurring'] ? ` <span class="muted">(${esc(i['recurring'])})</span>` : ''}</td>
    <td class="n">${esc(i.quantity)}</td><td class="n">${m(i.unitPrice)}</td><td class="n">${i.discountPct ? `${esc(i.discountPct)}%` : ''}</td>
    <td class="n">${i.taxRate ? `${esc(Math.round(i.taxRate * 10000) / 100)}%` : ''}</td><td class="n">${m(i.lineTotal)}</td></tr>`).join('');
  const status = q['status'] === 'accepted'
    ? `<p class="ok">Accepted by ${esc(q['signerName'])} on ${esc(String(q['acceptedAt'] instanceof Date ? (q['acceptedAt'] as Date).toISOString() : q['acceptedAt']).slice(0, 10))}. Thank you!</p>`
    : q['status'] === 'declined' ? '<p class="bad">This quote was declined.</p>'
    : expired ? '<p class="bad">This quote has expired. Please contact us for an updated quote.</p>' : '';
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Quote ${esc(q['number'])}</title>
<style>body{font-family:system-ui,sans-serif;color:#111;max-width:860px;margin:0 auto;padding:24px 16px}h1{font-size:22px;margin:0}
.muted{color:#666}table{width:100%;border-collapse:collapse;margin:20px 0;font-size:14px}th,td{padding:8px 6px;border-bottom:1px solid #eee;text-align:left}
.n{text-align:right;white-space:nowrap}.tot td{border:0}.grand td{font-weight:700;font-size:16px}.ok{background:#ecfdf5;color:#065f46;padding:12px;border-radius:8px}
.bad{background:#fef2f2;color:#991b1b;padding:12px;border-radius:8px}.note{background:#eef2ff;color:#3730a3;padding:12px;border-radius:8px}
form{display:grid;gap:10px;max-width:420px}input,textarea{font:inherit;padding:8px;border:1px solid #ccc;border-radius:6px}
button{font:inherit;padding:10px 14px;border:0;border-radius:6px;cursor:pointer}.accept{background:#16a34a;color:#fff}.decline{background:#f3f4f6}
.wrap{overflow-x:auto}@media print{form,details{display:none}}</style></head><body>
<p class="muted">${esc(q['sellerName'] ?? '')}</p>
<h1>Quote ${esc(q['number'])}${q['title'] ? `: ${esc(q['title'])}` : ''}</h1>
<p class="muted">Prepared for ${esc(q['companyName'] ?? q['contactName'] ?? '')}${q['validUntil'] ? ` · Valid until ${esc(String(q['validUntil'] instanceof Date ? (q['validUntil'] as Date).toISOString() : q['validUntil']).slice(0, 10))}` : ''}</p>
<p><a href="${esc(String(q['publicToken']))}/pdf">Download PDF</a></p>
${notice ? `<p class="note">${esc(notice)}</p>` : ''}${status}
<div class="wrap"><table><thead><tr><th>Item</th><th class="n">Qty</th><th class="n">Price</th><th class="n">Disc.</th><th class="n">Tax</th><th class="n">Amount</th></tr></thead>
<tbody>${rows}</tbody><tbody>
<tr class="tot"><td colspan="5" class="n">Subtotal</td><td class="n">${m(q['subtotal'])}</td></tr>
${Number(q['discountTotal']) ? `<tr class="tot"><td colspan="5" class="n">Discount (${esc(Number(q['discountPct']))}%)</td><td class="n">-${m(q['discountTotal'])}</td></tr>` : ''}
${Number(q['taxTotal']) ? `<tr class="tot"><td colspan="5" class="n">Tax</td><td class="n">${m(q['taxTotal'])}</td></tr>` : ''}
<tr class="tot grand"><td colspan="5" class="n">Total</td><td class="n">${m(q['total'])}</td></tr></tbody></table></div>
${q['notes'] ? `<h2 style="font-size:16px">Notes</h2><p>${esc(q['notes']).replace(/\n/g, '<br>')}</p>` : ''}
${q['terms'] ? `<h2 style="font-size:16px">Terms</h2><p class="muted" style="font-size:13px">${esc(q['terms']).replace(/\n/g, '<br>')}</p>` : ''}
${open ? `<h2 style="font-size:16px">Accept this quote</h2>
<form method="post" action="${esc(String(q['publicToken']))}/accept">
<label>Full name<br><input name="name" required maxlength="200" autocomplete="name"></label>
<label>Email<br><input name="email" type="email" required maxlength="200" autocomplete="email"></label>
<label><input type="checkbox" name="agree" value="yes" required> I agree to the terms above and accept this quote. Typing my name acts as my signature.</label>
<button class="accept" type="submit">Accept quote</button></form>
<details style="margin-top:16px"><summary>Decline</summary><form method="post" action="${esc(String(q['publicToken']))}/decline" style="margin-top:10px">
<label>Reason (optional)<br><textarea name="reason" rows="3" maxlength="2000"></textarea></label><button class="decline" type="submit">Decline quote</button></form></details>` : ''}
</body></html>`;
}

publicQuotesRouter.get('/:token/pdf', async (c) => {
  try {
    const r = await renderPdf(c.req.param('token'));
    return r ? pdfResponse(c, r.number, r.pdf) : c.text('Quote not found', 404);
  } catch (err) {
    return handleRouteError(c, err, 'GET /forms/q/:token/pdf');
  }
});

publicQuotesRouter.get('/:token', async (c) => {
  const q = await publicQuote(c.req.param('token'));
  if (!q) return c.text('Quote not found', 404);
  if (q['status'] === 'sent' || q['status'] === 'draft') {
    // First view: mark viewed and tell the owner, once.
    const first = rowsOf(await sharedDb.execute(sql`
      UPDATE "crmQuotes" SET status = CASE WHEN status = 'sent' THEN 'viewed' ELSE status END, "viewedAt" = COALESCE("viewedAt", now())
      WHERE id = ${q['id'] as string} AND "viewedAt" IS NULL RETURNING id
    `)).length;
    if (first) {
      await activity(String(q['tenantId']), {
        type: 'note', subject: `Quote ${String(q['number'])} viewed`, contactId: q['contactId'], dealId: q['dealId'],
        metadata: { direction: 'inbound', quoteId: q['id'] },
      });
    }
  }
  const notice = c.req.query('done') === 'accepted' ? 'Thank you, your acceptance has been recorded.' : c.req.query('done') === 'declined' ? 'Thanks for letting us know.' : undefined;
  return c.html(renderQuote(q, await loadItems(String(q['id'])), notice));
});

async function formData(c: Context): Promise<Record<string, string>> {
  const ct = c.req.header('content-type') ?? '';
  const raw: Record<string, unknown> = ct.includes('application/json') ? await body(c) : await c.req.parseBody();
  return Object.fromEntries(Object.entries(raw).map(([k, v]) => [k, typeof v === 'string' ? v.trim() : '']));
}

publicQuotesRouter.post('/:token/accept', async (c) => {
  try {
    const q = await publicQuote(c.req.param('token'));
    if (!q) return c.text('Quote not found', 404);
    const f = await formData(c);
    const name = (f['name'] ?? '').slice(0, 200);
    const email = (f['email'] ?? '').toLowerCase().slice(0, 200);
    if (!name || !EMAIL_RE.test(email) || f['agree'] !== 'yes') {
      return c.html(renderQuote(q, await loadItems(String(q['id'])), 'Please enter your name and email and tick the box to accept.'), 400);
    }
    const ip = c.req.header('x-forwarded-for')?.split(',')[0]?.trim() ?? c.req.header('x-real-ip') ?? 'unknown';
    const r = await acceptQuote(q, { signerName: name, signerEmail: email, ip });
    if ('error' in r) return c.html(renderQuote(q, await loadItems(String(q['id'])), r.error), 409);
    return c.redirect(`../${c.req.param('token')}?done=accepted`, 303);
  } catch (err) {
    return handleRouteError(c, err, 'POST /forms/q/:token/accept');
  }
});

publicQuotesRouter.post('/:token/decline', async (c) => {
  try {
    const q = await publicQuote(c.req.param('token'));
    if (!q) return c.text('Quote not found', 404);
    const f = await formData(c);
    const reason = (f['reason'] ?? '').slice(0, 2000) || null;
    const done = rowsOf(await sharedDb.execute(sql`
      UPDATE "crmQuotes" SET status = 'declined', "declinedAt" = now(), "declineReason" = ${reason}, "updatedAt" = now()
      WHERE id = ${q['id'] as string} AND status NOT IN ('accepted', 'declined') RETURNING id
    `)).length;
    if (done) {
      await activity(String(q['tenantId']), {
        type: 'note', subject: `Quote ${String(q['number'])} declined`, body: reason, contactId: q['contactId'], dealId: q['dealId'],
        metadata: { direction: 'inbound', quoteId: q['id'] },
      });
      await triggerWorkflow(String(q['tenantId']), 'quote_declined', { quoteId: q['id'], dealId: q['dealId'] });
    }
    return c.redirect(`../${c.req.param('token')}?done=declined`, 303);
  } catch (err) {
    return handleRouteError(c, err, 'POST /forms/q/:token/decline');
  }
});
