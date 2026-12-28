import type { EntityRecord, RecordEvent, VeskaPluginContext } from '@veska/sdk';

interface Config { accessToken: string; realmId?: string; environment?: string; itemId?: string }
type Ctx = VeskaPluginContext<Config>;
interface Contact { name?: string; email?: string | null; phone?: string | null; company?: string | null }
interface Invoice {
  number?: string; customer_id?: string; currency?: string; issue_date?: string; due_date?: string; payment_date?: string;
  total?: number; tax_total?: number; vendorId?: string; supplierId?: string;
  line_items?: Array<{ description?: string; quantity?: number; unit_price?: number }>;
}

/** `once` makes QuickBooks answer a repeated request with the first result instead of adding a second record. */
async function call<T>(ctx: Ctx, path: string, body?: unknown, once?: string): Promise<T> {
  const { realmId, environment, accessToken } = ctx.config;
  if (!realmId) throw new Error('Connect QuickBooks again: the company is missing');
  const host = environment === 'sandbox' ? 'sandbox-quickbooks.api.intuit.com' : 'quickbooks.api.intuit.com';
  const url = `https://${host}/v3/company/${realmId}/${path}${path.includes('?') ? '&' : '?'}minorversion=75${once ? `&requestid=${once}` : ''}`;
  const res = await fetch(url, {
    method: body ? 'POST' : 'GET',
    headers: { Authorization: `Bearer ${accessToken}`, Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  if (!res.ok) throw new Error(`QuickBooks answered ${res.status}: ${(await res.text()).slice(0, 300)}`);
  return (await res.json()) as T;
}

async function firstId(ctx: Ctx, kind: 'Customer' | 'Item', where: string): Promise<string | undefined> {
  const found = await call<{ QueryResponse: Record<string, Array<{ Id: string }> | undefined> }>(
    ctx, `query?query=${encodeURIComponent(`select Id from ${kind} where ${where} maxresults 1`)}`,
  );
  return found.QueryResponse[kind]?.[0]?.Id;
}

async function customerFor(contact: EntityRecord<Contact> | null, ctx: Ctx): Promise<string> {
  const key = `customer:${contact?.id ?? 'unknown'}`;
  const known = await ctx.storage.get<string>(key);
  if (known) return known;
  // QuickBooks refuses colons, tabs and line breaks in names, and names over 100 characters.
  const name = (contact?.data.name || contact?.data.email || 'Unknown customer').replace(/[:\t\r\n]+/g, ' ').slice(0, 100);
  const escaped = name.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
  let id = await firstId(ctx, 'Customer', `DisplayName = '${escaped}'`);
  if (!id) {
    const made = await call<{ Customer: { Id: string } }>(ctx, 'customer', {
      DisplayName: name,
      ...(contact?.data.company ? { CompanyName: contact.data.company.slice(0, 100) } : {}),
      ...(contact?.data.email ? { PrimaryEmailAddr: { Address: contact.data.email } } : {}),
      ...(contact?.data.phone ? { PrimaryPhone: { FreeFormNumber: contact.data.phone.slice(0, 30) } } : {}),
    }, `c-${contact?.id ?? 'unknown'}`);
    id = made.Customer.Id;
  }
  await ctx.storage.set(key, id);
  return id;
}

/** Contact.created */
export async function onContactCreated({ record }: RecordEvent<Contact>, ctx: Ctx) {
  return { quickbooksCustomerId: await customerFor(record, ctx) };
}

interface Sent { id: string; customerId: string; total: number }

async function invoiceFor(record: EntityRecord<Invoice>, ctx: Ctx): Promise<Sent> {
  const known = await ctx.storage.get<Sent>(`invoice:${record.id}`);
  if (known) return known;
  const inv = record.data;
  const contact = inv.customer_id ? await ctx.entities.findOne<Contact>('Contact', inv.customer_id) : null;
  const customerId = await customerFor(contact, ctx);
  const itemId = ctx.config.itemId || (await firstId(ctx, 'Item', "Type = 'Service'"));
  if (!itemId) throw new Error('QuickBooks has no service item to sell. Add one, or set the item in the plugin settings.');

  const round = (n: number) => Math.round(n * 100) / 100;
  const tax = Number(inv.tax_total ?? 0);
  const total = Number(inv.total ?? 0);
  const net = round(total - tax);
  let lines = (inv.line_items ?? []).map((l) => ({
    description: l.description ?? 'Item', quantity: l.quantity ?? 1, price: l.unit_price ?? 0, amount: round((l.quantity ?? 1) * (l.unit_price ?? 0)),
  }));
  // Discounts and shipping are not lines here, so when the lines do not add up one line carries the real amount.
  if (round(lines.reduce((n, l) => n + l.amount, 0)) !== net) lines = [{ description: `Invoice ${inv.number ?? ''}`.trim(), quantity: 1, price: net, amount: net }];

  const made = await call<{ Invoice: { Id: string; TotalAmt?: number } }>(ctx, 'invoice', {
    ...(inv.number ? { DocNumber: inv.number.slice(0, 21) } : {}),
    ...(inv.issue_date ? { TxnDate: inv.issue_date.slice(0, 10) } : {}),
    ...(inv.due_date ? { DueDate: inv.due_date.slice(0, 10) } : {}),
    CurrencyRef: { value: (inv.currency ?? 'USD').toUpperCase() },
    CustomerRef: { value: customerId },
    Line: lines.map((l) => ({
      Amount: l.amount, Description: l.description, DetailType: 'SalesItemLineDetail',
      SalesItemLineDetail: { ItemRef: { value: itemId }, Qty: l.quantity, UnitPrice: l.price },
    })),
    ...(tax ? { TxnTaxDetail: { TotalTax: tax } } : {}),
  }, `i-${record.id}`);
  const sent = { id: made.Invoice.Id, customerId, total: made.Invoice.TotalAmt ?? total };
  await ctx.storage.set(`invoice:${record.id}`, sent);
  await ctx.audit.log('quickbooks.invoice.synced', {
    invoiceId: record.id, quickbooksInvoiceId: sent.id, ...(sent.total !== total ? { totalInQuickbooks: sent.total, totalInVeska: total } : {}),
  });
  return sent;
}

const isBill = (inv: Invoice) => !!(inv.vendorId ?? inv.supplierId);

/** Invoice.sent */
export async function onInvoiceSent({ record }: RecordEvent<Invoice>, ctx: Ctx) {
  if (isBill(record.data)) return { skipped: 'Vendor bills are not exported' };
  return { quickbooksInvoiceId: (await invoiceFor(record, ctx)).id };
}

/** Invoice.paid */
export async function onInvoicePaid({ record }: RecordEvent<Invoice>, ctx: Ctx) {
  if (isBill(record.data)) return { skipped: 'Vendor bills are not exported' };
  const invoice = await invoiceFor(record, ctx);
  const made = await call<{ Payment: { Id: string } }>(ctx, 'payment', {
    CustomerRef: { value: invoice.customerId },
    CurrencyRef: { value: (record.data.currency ?? 'USD').toUpperCase() },
    TotalAmt: invoice.total,
    ...(record.data.payment_date ? { TxnDate: record.data.payment_date.slice(0, 10) } : {}),
    Line: [{ Amount: invoice.total, LinkedTxn: [{ TxnId: invoice.id, TxnType: 'Invoice' }] }],
  }, `p-${record.id}`);
  return { quickbooksInvoiceId: invoice.id, quickbooksPaymentId: made.Payment.Id };
}
