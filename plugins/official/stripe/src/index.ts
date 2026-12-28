import type { InboundEvent, VeskaPluginContext } from '@veska/sdk';

interface StripeCustomer {
  id: string;
  email?: string | null;
  name?: string | null;
  phone?: string | null;
}

interface StripeInvoice {
  id: string;
  number?: string | null;
  customer_email?: string | null;
  customer_name?: string | null;
  currency: string;
  amount_paid: number;
  tax?: number | null;
  created: number;
  due_date?: number | null;
  status_transitions?: { paid_at?: number | null };
}

// Stripe counts these in whole units, not hundredths.
const WHOLE_UNITS = 'bif clp djf gnf jpy kmf krw mga pyg rwf ugx vnd vuv xaf xof xpf'.split(' ');
const day = (seconds: number) => new Date(seconds * 1000).toISOString().slice(0, 10);

async function contactFor(email: string | null | undefined, name: string | null | undefined, phone: string | null | undefined, ctx: VeskaPluginContext) {
  if (!email) return undefined;
  const [existing] = await ctx.entities.find({ entityType: 'Contact', filters: { email }, limit: 1 });
  if (existing) return existing.id;
  const { id } = await ctx.entities.create({
    entityType: 'Contact',
    data: { name: name || email, email, source: 'stripe', ...(phone ? { phone } : {}) },
  });
  return id;
}

/** customer.created */
export async function onCustomerCreated({ payload }: InboundEvent<StripeCustomer>, ctx: VeskaPluginContext) {
  const contactId = await contactFor(payload.email, payload.name, payload.phone, ctx);
  return contactId ? { contactId } : { skipped: 'The Stripe customer has no email address' };
}

/** invoice.paid */
export async function onInvoicePaid({ payload: invoice }: InboundEvent<StripeInvoice>, ctx: VeskaPluginContext) {
  // Stripe repeats events, and free trials are paid invoices of zero.
  if (!invoice.amount_paid) return { skipped: 'Nothing was paid' };
  const known = await ctx.storage.get<string>(`invoice:${invoice.id}`);
  if (known) return { invoiceId: known };

  const units = (n: number) => (WHOLE_UNITS.includes(invoice.currency.toLowerCase()) ? n : n / 100);
  const paidOn = day(invoice.status_transitions?.paid_at ?? invoice.created);
  const contactId = await contactFor(invoice.customer_email, invoice.customer_name, null, ctx);
  const { id } = await ctx.entities.create({
    entityType: 'Invoice',
    data: {
      number: invoice.number || invoice.id,
      status: 'paid',
      issue_date: day(invoice.created),
      due_date: day(invoice.due_date ?? invoice.created),
      payment_date: paidOn,
      payment_method: 'Stripe',
      total: units(invoice.amount_paid),
      amount_paid: units(invoice.amount_paid),
      ...(invoice.tax ? { tax_total: units(invoice.tax) } : {}),
      ...(contactId ? { customer_id: contactId } : {}),
      currency: invoice.currency.toUpperCase(),
      line_items: [],
      notes: `Imported from Stripe invoice ${invoice.id}`,
    },
  });
  await ctx.storage.set(`invoice:${invoice.id}`, id);
  await ctx.audit.log('stripe.invoice.synced', { stripeInvoiceId: invoice.id, invoiceId: id });
  return { invoiceId: id };
}
