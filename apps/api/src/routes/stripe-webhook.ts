import { Hono } from 'hono';
import { sql } from 'drizzle-orm';
import { sharedDb } from '../shared.js';
import { fromStripeAmount, getStripe } from '../lib/stripe.js';
import { applyPayment } from '../lib/invoice-money.js';

export const stripeWebhookRouter = new Hono();

// ── POST /webhooks/stripe ─────────────────────────────────────
// Authenticated by Stripe signature — must be mounted BEFORE requireSession().

stripeWebhookRouter.post('/', async (c) => {
  const sig = c.req.header('stripe-signature');
  const webhookSecret = process.env['STRIPE_WEBHOOK_SECRET'];

  if (!sig || !webhookSecret) {
    return c.json({ error: 'Missing Stripe signature or webhook secret' }, 400);
  }

  let event;
  try {
    const stripe = getStripe();
    const rawBody = await c.req.raw.arrayBuffer();
    event = stripe.webhooks.constructEvent(Buffer.from(rawBody), sig, webhookSecret);
  } catch (err) {
    return c.json({ error: `Webhook signature verification failed: ${String(err)}` }, 400);
  }

  try {
    if (event.type === 'checkout.session.completed') {
      const session = event.data.object;
      const { tenantId, invoiceId } = session.metadata ?? {};

      if (tenantId && invoiceId) {
        const paymentIntent = typeof session.payment_intent === 'string'
          ? session.payment_intent
          : (session.payment_intent?.id ?? null);
        const paid = fromStripeAmount(session.amount_total ?? 0, session.currency ?? 'usd') / 100;

        // One transaction: Stripe repeats events, and each payment must count exactly once.
        await sharedDb.transaction(async (tx) => {
          const fresh = await tx.execute(sql`
            INSERT INTO "stripeWebhookEvents" ("tenantId", "stripeEventId", "type")
            VALUES (${tenantId}, ${event.id}, ${event.type})
            ON CONFLICT ("stripeEventId") DO NOTHING RETURNING "stripeEventId"
          `) as unknown as unknown[];
          if (!fresh.length) return;
          const [invoice] = await tx.execute(sql`
            SELECT data FROM "entityRecords"
            WHERE id::text = ${invoiceId} AND "tenantId"::text = ${tenantId} AND "entityType" = 'Invoice' FOR UPDATE
          `) as unknown as Array<{ data: Record<string, unknown> }>;
          if (!invoice) return;
          const next = applyPayment(invoice.data, { amount: paid || undefined, date: new Date().toISOString().slice(0, 10), method: 'Stripe' });
          if ('error' in next) {
            // The money arrived but does not fit the invoice, for example two payments at once.
            console.error(`[stripe] payment of ${paid} for invoice ${invoiceId} was not applied: ${next.error}`);
            return;
          }
          await tx.execute(sql`
            UPDATE "entityRecords" SET data = ${JSON.stringify({ ...next.data, stripePaymentIntentId: paymentIntent })}::jsonb, "updatedAt" = now()
            WHERE id::text = ${invoiceId} AND "tenantId"::text = ${tenantId}
          `);
        });
      }
    }

    return c.json({ received: true });
  } catch (error) {
    return c.json({ error: String(error) }, 500);
  }
});
