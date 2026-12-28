import type { EntityRecord, RecordEvent, VeskaPluginContext } from '@veska/sdk';

interface Config {
  accessToken: string;
  /** The Xero organisation, found once after sign-in. */
  organisationId?: string;
  salesAccountCode?: string;
  paymentAccountCode?: string;
  taxType?: string;
}
type Ctx = VeskaPluginContext<Config>;
interface Contact { name?: string; email?: string | null; phone?: string | null }
interface Invoice {
  number?: string; customer_id?: string; currency?: string; issue_date?: string; due_date?: string; payment_date?: string;
  total?: number; tax_total?: number; vendorId?: string; supplierId?: string;
  line_items?: Array<{ description?: string; quantity?: number; unit_price?: number; tax_rate?: number }>;
}

/** `once` makes Xero answer a repeated request with the first result instead of adding a second record. */
async function post<T>(ctx: Ctx, path: string, body: unknown, once: string): Promise<T> {
  if (!ctx.config.organisationId) throw new Error('Connect Xero again: the organisation is missing');
  const res = await fetch(`https://api.xero.com/api.xro/2.0/${path}`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${ctx.config.accessToken}`,
      'Xero-tenant-id': ctx.config.organisationId,
      'Idempotency-Key': once,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`Xero answered ${res.status}: ${(await res.text()).slice(0, 300)}`);
  return (await res.json()) as T;
}

/** Runs once after sign-in: finds which organisation was chosen. */
export async function onConnect(_input: unknown, ctx: Ctx) {
  const res = await fetch('https://api.xero.com/connections', { headers: { Authorization: `Bearer ${ctx.config.accessToken}`, Accept: 'application/json' } });
  if (!res.ok) throw new Error(`Xero answered ${res.status}`);
  const [org] = (await res.json()) as Array<{ tenantId: string; tenantName: string }>;
  if (!org) throw new Error('No Xero organisation was chosen');
  return { organisationId: org.tenantId, organisationName: org.tenantName };
}

async function contactFor(contact: EntityRecord<Contact> | null, ctx: Ctx): Promise<string> {
  const key = `contact:${contact?.id ?? 'unknown'}`;
  const known = await ctx.storage.get<string>(key);
  if (known) return known;
  // Xero returns the existing contact when the name is already taken.
  const made = await post<{ Contacts: Array<{ ContactID: string }> }>(ctx, 'Contacts', {
    Contacts: [{
      Name: (contact?.data.name || contact?.data.email || 'Unknown customer').slice(0, 255),
      ...(contact?.data.email ? { EmailAddress: contact.data.email } : {}),
      ...(contact?.data.phone ? { Phones: [{ PhoneType: 'DEFAULT', PhoneNumber: contact.data.phone.slice(0, 50) }] } : {}),
    }],
  }, `contact-${contact?.id ?? 'unknown'}`);
  const id = made.Contacts[0]!.ContactID;
  await ctx.storage.set(key, id);
  return id;
}

/** Contact.created */
export async function onContactCreated({ record }: RecordEvent<Contact>, ctx: Ctx) {
  return { xeroContactId: await contactFor(record, ctx) };
}

interface Sent { id: string; draft: boolean }

async function invoiceFor(record: EntityRecord<Invoice>, ctx: Ctx): Promise<Sent> {
  const known = await ctx.storage.get<Sent>(`invoice:${record.id}`);
  if (known) return known;
  const inv = record.data;
  const contact = inv.customer_id ? await ctx.entities.findOne<Contact>('Contact', inv.customer_id) : null;
  const contactId = await contactFor(contact, ctx);

  const round = (n: number) => Math.round(n * 100) / 100;
  const tax = round(Number(inv.tax_total ?? 0));
  const net = round(Number(inv.total ?? 0) - tax);
  let lines = (inv.line_items ?? []).map((l) => {
    const amount = round((l.quantity ?? 1) * (l.unit_price ?? 0));
    return { description: l.description ?? 'Item', quantity: l.quantity ?? 1, price: l.unit_price ?? 0, amount, tax: round((amount * (l.tax_rate ?? 0)) / 100) };
  });
  // Discounts and shipping are not lines here, so when the lines do not add up one line carries the real amounts.
  const adds = round(lines.reduce((n, l) => n + l.amount, 0)) === net && round(lines.reduce((n, l) => n + l.tax, 0)) === tax;
  if (!adds) lines = [{ description: `Invoice ${inv.number ?? ''}`.trim(), quantity: 1, price: net, amount: net, tax }];

  // Without a tax type Xero would work out its own tax, so the invoice waits as a draft for someone to check.
  const draft = tax > 0 && !ctx.config.taxType;
  const day = (v?: string) => (v ?? new Date().toISOString()).slice(0, 10);
  const made = await post<{ Invoices: Array<{ InvoiceID: string }> }>(ctx, 'Invoices', {
    Invoices: [{
      Type: 'ACCREC',
      Contact: { ContactID: contactId },
      Date: day(inv.issue_date),
      DueDate: day(inv.due_date ?? inv.issue_date),
      CurrencyCode: (inv.currency ?? 'USD').toUpperCase(),
      ...(inv.number ? { InvoiceNumber: inv.number } : {}),
      Status: draft ? 'DRAFT' : 'AUTHORISED',
      LineAmountTypes: tax ? 'Exclusive' : 'NoTax',
      LineItems: lines.map((l) => ({
        Description: l.description, Quantity: l.quantity, UnitAmount: l.price, AccountCode: ctx.config.salesAccountCode || '200',
        ...(tax && ctx.config.taxType ? { TaxType: ctx.config.taxType, TaxAmount: l.tax } : {}),
      })),
    }],
  }, `invoice-${record.id}`);
  const sent = { id: made.Invoices[0]!.InvoiceID, draft };
  await ctx.storage.set(`invoice:${record.id}`, sent);
  await ctx.audit.log('xero.invoice.synced', { invoiceId: record.id, xeroInvoiceId: sent.id, draft });
  return sent;
}

const isBill = (inv: Invoice) => !!(inv.vendorId ?? inv.supplierId);

/** Invoice.sent */
export async function onInvoiceSent({ record }: RecordEvent<Invoice>, ctx: Ctx) {
  if (isBill(record.data)) return { skipped: 'Vendor bills are not exported' };
  const { id, draft } = await invoiceFor(record, ctx);
  return { xeroInvoiceId: id, ...(draft ? { note: 'Saved as a draft in Xero because no tax type is set' } : {}) };
}

/** Invoice.paid */
export async function onInvoicePaid({ record }: RecordEvent<Invoice>, ctx: Ctx) {
  if (isBill(record.data)) return { skipped: 'Vendor bills are not exported' };
  const { id, draft } = await invoiceFor(record, ctx);
  if (draft) return { xeroInvoiceId: id, note: 'The invoice is a draft in Xero, so the payment was not recorded there' };
  if (!ctx.config.paymentAccountCode) return { xeroInvoiceId: id, note: 'Set a bank account code to record payments in Xero too' };
  const made = await post<{ Payments: Array<{ PaymentID: string }> }>(ctx, 'Payments', {
    Payments: [{
      Invoice: { InvoiceID: id },
      Account: { Code: ctx.config.paymentAccountCode },
      Date: (record.data.payment_date ?? new Date().toISOString()).slice(0, 10),
      Amount: Number(record.data.total ?? 0),
    }],
  }, `payment-${record.id}`);
  return { xeroInvoiceId: id, xeroPaymentId: made.Payments[0]!.PaymentID };
}
