import type { InboundEvent, VeskaPluginContext } from '@veska/sdk';

interface ShopifyCustomer {
  id: number | string;
  email?: string | null;
  first_name?: string | null;
  last_name?: string | null;
  phone?: string | null;
}

interface ShopifyOrder {
  id: number | string;
  /** Human order number, for example "#1001". */
  name: string;
  email?: string | null;
  currency: string;
  /** Shopify sends money as text, for example "19.99". */
  total_price: string;
  subtotal_price?: string;
  total_tax?: string;
  financial_status?: string | null;
  created_at?: string;
  customer?: ShopifyCustomer | null;
  line_items?: Array<{ title: string; quantity: number; price: string; sku?: string | null }>;
}

const day = (value?: string) => {
  const d = new Date(value ?? Date.now());
  return (Number.isNaN(d.getTime()) ? new Date() : d).toISOString().slice(0, 10);
};

async function contactFor(customer: Partial<ShopifyCustomer>, ctx: VeskaPluginContext): Promise<string | undefined> {
  const email = customer.email?.trim();
  if (!email) return undefined;
  const [existing] = await ctx.entities.find({ entityType: 'Contact', filters: { email }, limit: 1 });
  if (existing) return existing.id;
  const name = [customer.first_name, customer.last_name].map((s) => s?.trim()).filter(Boolean).join(' ');
  const { id } = await ctx.entities.create({
    entityType: 'Contact',
    data: { name: name || email, email, source: 'shopify', ...(customer.phone ? { phone: customer.phone } : {}) },
  });
  return id;
}

/** customers/create */
export async function onCustomerCreated({ payload }: InboundEvent<ShopifyCustomer>, ctx: VeskaPluginContext) {
  const contactId = await contactFor(payload, ctx);
  return contactId ? { contactId } : { skipped: 'The Shopify customer has no email address' };
}

/** orders/create */
export async function onOrderCreated({ payload: order }: InboundEvent<ShopifyOrder>, ctx: VeskaPluginContext) {
  const known = await ctx.storage.get<string>(`order:${order.id}`);
  if (known) return { invoiceId: known };

  const contactId = await contactFor({ ...order.customer, email: order.customer?.email ?? order.email ?? null }, ctx);
  const paid = order.financial_status === 'paid';
  const total = Number(order.total_price);
  const { id } = await ctx.entities.create({
    entityType: 'Invoice',
    data: {
      number: order.name,
      status: paid ? 'paid' : 'sent',
      ...(contactId ? { customer_id: contactId } : {}),
      issue_date: day(order.created_at),
      due_date: day(order.created_at),
      currency: order.currency.toUpperCase(),
      ...(order.subtotal_price ? { subtotal: Number(order.subtotal_price) } : {}),
      ...(Number(order.total_tax) ? { tax_total: Number(order.total_tax) } : {}),
      total,
      ...(paid ? { amount_paid: total, payment_date: day(order.created_at), payment_method: 'Shopify' } : {}),
      line_items: (order.line_items ?? []).map((li) => ({
        description: li.title, quantity: li.quantity, unit_price: Number(li.price), ...(li.sku ? { sku: li.sku } : {}),
      })),
      notes: `Imported from Shopify order ${order.name}`,
    },
  });
  await ctx.storage.set(`order:${order.id}`, id);
  await ctx.audit.log('shopify.order.synced', { shopifyOrderId: order.id, invoiceId: id });
  return { invoiceId: id };
}

/** orders/paid. Shopify may send this before orders/create, or without it. */
export async function onOrderPaid(input: InboundEvent<ShopifyOrder>, ctx: VeskaPluginContext) {
  const order = input.payload;
  const known = await ctx.storage.get<string>(`order:${order.id}`);
  if (!known) return onOrderCreated({ ...input, payload: { ...order, financial_status: 'paid' } }, ctx);
  const invoice = await ctx.entities.findOne<{ status?: string }>('Invoice', known);
  if (!invoice || invoice.data.status === 'paid') return { invoiceId: known };
  await ctx.entities.update('Invoice', known, {
    status: 'paid', amount_paid: Number(order.total_price), payment_date: day(), payment_method: 'Shopify',
  });
  return { invoiceId: known };
}

/** orders/cancelled. A paid order needs a refund decision, so only unpaid ones are voided. */
export async function onOrderCancelled({ payload: order }: InboundEvent<ShopifyOrder>, ctx: VeskaPluginContext) {
  const known = await ctx.storage.get<string>(`order:${order.id}`);
  const invoice = known ? await ctx.entities.findOne<{ status?: string }>('Invoice', known) : null;
  if (!known || !invoice) return { skipped: 'This order was never imported' };
  if (invoice.data.status === 'paid') return { skipped: 'The invoice is paid. Refund or adjust it by hand.' };
  await ctx.entities.update('Invoice', known, { status: 'void' });
  return { invoiceId: known };
}
