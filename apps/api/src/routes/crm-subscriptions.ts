/** Subscriptions, recurring revenue and customer health (/api/v1/crm-subscriptions). */
import { Hono, type Context } from 'hono';
import { zValidator } from '@hono/zod-validator';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { sharedDb } from '../shared.js';
import type { TenantContext } from '../middleware/tenant-context.js';
import { handleRouteError } from '../lib/api-error.js';
import { AiUnavailableError } from '../lib/crm-ai.js';
import { retentionPlan, scoreCustomers } from '../lib/customer-health.js';
import { userCan } from '../lib/permissions.js';
import { SubscriptionError, addMonths, cancel, cents, change, customerKey, day, mrrOf, nextPeriod, nextRenewal, overview, periodAmount, record, renew, rowsOf, startBilling, today, type Interval, type Row } from '../lib/subscriptions.js';

type Vars = { Variables: TenantContext };
type C = Context<Vars>;
export const crmSubscriptionsRouter = new Hono<Vars>();
const who = (c: C) => c.get('tenantCtx') as { tenantId: string; identityId: string };

async function guarded(c: C, label: string, fn: () => Promise<Response>): Promise<Response> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof SubscriptionError) return c.json({ error: err.message }, err.status);
    if (err instanceof AiUnavailableError) return c.json({ error: err.message }, 503);
    return handleRouteError(c, err, label);
  }
}
const valid = <T extends z.ZodTypeAny>(schema: T) => zValidator('json', schema, (r, c) => {
  if (!r.success) return c.json({ error: r.error.issues[0]?.message ?? 'Check what you entered' }, 400);
  return undefined;
});

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Choose a date').refine((d) => !Number.isNaN(Date.parse(d)) && new Date(`${d}T00:00:00Z`).toISOString().startsWith(d) && d > '1990', 'Choose a date');
const terms = z.object({
  name: z.string().trim().min(1, 'Say what the customer pays for').max(200),
  quantity: z.number().positive('The quantity must be more than 0').max(1_000_000).default(1),
  unitPrice: z.number().min(0).max(100_000_000),
  interval: z.enum(['weekly', 'monthly', 'quarterly', 'annually']),
  termMonths: z.number().int().min(1).max(120).nullable().default(null),
  autoRenew: z.boolean().default(true),
  noticeDays: z.number().int().min(0).max(365).default(30),
  ownerId: z.string().nullish(),
  notes: z.string().max(5000).nullish(),
});
const creation = terms.extend({
  contactId: z.string().nullish(), companyId: z.string().nullish(), quoteItemId: z.string().nullish(),
  currency: z.string().regex(/^[A-Z]{3}$/, 'Use a three letter currency code').default('USD'),
  startOn: date, billing: z.boolean().default(false), firstInvoiceOn: date.nullish(),
});

async function mayInvoice(c: C) {
  if (!(await userCan(who(c).tenantId, c.get('userId' as never) as string, 'invoices:write'))) throw new SubscriptionError('You need permission for invoices to turn on billing', 403);
}

const SELECT = sql`
  SELECT s.id, s."contactId", s."companyId", s.name, s.quantity::float8 AS quantity, s."unitPrice"::float8 AS "unitPrice", s.currency, s.interval, s.status, s."startOn"::text AS "startOn", s."termMonths", s."renewsOn"::text AS "renewsOn",
    s."autoRenew", s."noticeDays", s."cancelOn"::text AS "cancelOn", s."canceledOn"::text AS "canceledOn", s."cancelReason", s."ownerId", s."recurringInvoiceId", s.notes,
    COALESCE(co.name, c.name) AS customer, c.name AS "contactName", ${customerKey} AS "customerKey", r."nextRunDate"::text AS "nextInvoiceOn", r.status AS "billingStatus"
  FROM "crmSubscriptions" s LEFT JOIN "crmContacts" c ON c.id = s."contactId" LEFT JOIN "crmCompanies" co ON co.id = s."companyId" LEFT JOIN "recurringInvoices" r ON r.id = s."recurringInvoiceId"`;
const shown = (s: Row) => ({ ...s, amount: periodAmount(s), mrr: cents(mrrOf(s)) });
const one = async (tenantId: string, id: string) => {
  const s = rowsOf(await sharedDb.execute(sql`${SELECT} WHERE s.id = ${id} AND s."tenantId" = ${tenantId}`))[0];
  if (!s) throw new SubscriptionError('Subscription not found', 404);
  return shown(s);
};

crmSubscriptionsRouter.get('/', (c) => guarded(c, 'GET /crm-subscriptions', async () => {
  const { tenantId } = who(c);
  const q = `%${(c.req.query('q') ?? '').trim().replace(/[\\%_]/g, (x) => `\\${x}`)}%`;
  const [contactId, companyId, status] = [c.req.query('contactId') ?? null, c.req.query('companyId') ?? null, c.req.query('status') ?? null];
  const rows = rowsOf(await sharedDb.execute(sql`${SELECT}
    WHERE s."tenantId" = ${tenantId} AND (${contactId}::text IS NULL OR s."contactId" = ${contactId}) AND (${companyId}::text IS NULL OR s."companyId" = ${companyId})
      AND (${status}::text IS NULL OR s.status = ${status}) AND (s.name ILIKE ${q} OR co.name ILIKE ${q} OR c.name ILIKE ${q})
    ORDER BY (s.status = 'canceled'), LEAST(s."cancelOn", s."renewsOn") NULLS LAST, s."createdAt" DESC LIMIT 300
  `));
  return c.json({ subscriptions: rows.map(shown) });
}));

crmSubscriptionsRouter.get('/overview', (c) => guarded(c, 'GET /crm-subscriptions/overview', async () => c.json(await overview(who(c).tenantId))));

/** Repeating lines of accepted quotes that have no subscription yet. */
crmSubscriptionsRouter.get('/from-quotes', (c) => guarded(c, 'GET /crm-subscriptions/from-quotes', async () => {
  const { tenantId } = who(c);
  const rows = rowsOf(await sharedDb.execute(sql`
    SELECT i.id AS "quoteItemId", q.number, q."contactId", q."companyId", q.currency, i.description AS name, i.quantity::float8 AS quantity, i."unitPrice"::float8 AS price, i."discountPct"::float8 AS "lineDiscount", q."discountPct"::float8 AS "quoteDiscount",
      i.recurring, q."acceptedAt"::date::text AS "startOn", COALESCE(co.name, c.name) AS customer
    FROM "crmQuoteItems" i JOIN "crmQuotes" q ON q.id = i."quoteId" LEFT JOIN "crmContacts" c ON c.id = q."contactId" LEFT JOIN "crmCompanies" co ON co.id = q."companyId"
    WHERE q."tenantId" = ${tenantId} AND q.status = 'accepted' AND i.recurring IS NOT NULL AND COALESCE(q."contactId", q."companyId") IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM "crmSubscriptions" s WHERE s."tenantId" = ${tenantId} AND s."quoteItemId" = i.id) ORDER BY q."acceptedAt" DESC LIMIT 50
  `));
  return c.json({ lines: rows.map(({ price, lineDiscount, quoteDiscount, recurring, ...r }) => {
    const interval: Interval = recurring === 'yearly' ? 'annually' : (recurring as Interval);
    const start = day(r['startOn']) ?? today();
    const after = addMonths(start, { weekly: 0, monthly: 1, quarterly: 3, annually: 12 }[interval]);
    // The invoice made when the quote was accepted already covers the first period.
    return { ...r, startOn: start, interval, unitPrice: cents(Number(price) * (1 - Number(lineDiscount ?? 0) / 100) * (1 - Number(quoteDiscount ?? 0) / 100)), firstInvoiceOn: nextPeriod(start, interval, after > today() ? after : today()) };
  }) });
}));

crmSubscriptionsRouter.post('/', valid(creation), (c) => guarded(c, 'POST /crm-subscriptions', async () => {
  const { tenantId, identityId } = who(c);
  const b = c.req.valid('json');
  if (b.billing) await mayInvoice(c);
  if (!b.contactId && !b.companyId) throw new SubscriptionError('Choose a customer', 400);
  const person = b.contactId ? rowsOf(await sharedDb.execute(sql`SELECT id, "companyId", "ownerId" FROM "crmContacts" WHERE id = ${b.contactId} AND "tenantId" = ${tenantId}`))[0] : undefined;
  if (b.contactId && !person) throw new SubscriptionError('Contact not found', 404);
  const companyId = b.companyId ?? (person?.['companyId'] as string | null) ?? null;
  if (companyId && !rowsOf(await sharedDb.execute(sql`SELECT 1 FROM "crmCompanies" WHERE id = ${companyId} AND "tenantId" = ${tenantId}`)).length) throw new SubscriptionError('Company not found', 404);
  if (b.quoteItemId && !rowsOf(await sharedDb.execute(sql`SELECT 1 FROM "crmQuoteItems" i JOIN "crmQuotes" q ON q.id = i."quoteId" WHERE i.id = ${b.quoteItemId} AND q."tenantId" = ${tenantId} AND q.status = 'accepted'`)).length) throw new SubscriptionError('Quote line not found', 404);
  const now = today();
  const status = b.startOn > now ? 'upcoming' : 'active';
  // An old contract is added with its real start, and its term counts on to the present one.
  const renewsOn = b.termMonths ? (b.autoRenew ? nextRenewal(b.startOn, b.termMonths, now > b.startOn ? now : b.startOn) : addMonths(b.startOn, b.termMonths)) : null;
  if (renewsOn && renewsOn <= now) throw new SubscriptionError('This term has already ended. Use a later start or a longer term.', 400);
  const first = b.firstInvoiceOn && b.firstInvoiceOn >= now ? b.firstInvoiceOn : nextPeriod(b.startOn, b.interval, now);
  const id = await sharedDb.transaction(async (tx) => {
    const s = rowsOf(await tx.execute(sql`
      INSERT INTO "crmSubscriptions" ("tenantId", "contactId", "companyId", name, quantity, "unitPrice", currency, interval, status, "startOn", "termMonths", "renewsOn", "autoRenew", "noticeDays", "ownerId", "quoteItemId", notes)
      VALUES (${tenantId}, ${b.contactId ?? null}, ${companyId}, ${b.name}, ${b.quantity}, ${b.unitPrice}, ${b.currency}, ${b.interval}, ${status}, ${b.startOn}, ${b.termMonths}, ${renewsOn}, ${b.autoRenew}, ${b.noticeDays},
        ${b.ownerId || ((person?.['ownerId'] as string | null) ?? identityId)}, ${b.quoteItemId ?? null}, ${b.notes ?? null})
      ON CONFLICT DO NOTHING RETURNING *
    `))[0];
    if (!s) throw new SubscriptionError('This quote line already has a subscription');
    if (status === 'active') await record(tx, s, 'started', mrrOf(s), b.startOn);
    if (b.billing) await startBilling(tx, { ...s, startOn: b.startOn }, first);
    return String(s['id']);
  });
  return c.json(await one(tenantId, id), 201);
}));

// ── Customer health ───────────────────────────────────────────

crmSubscriptionsRouter.get('/customers', (c) => guarded(c, 'GET /crm-subscriptions/customers', async () => {
  const all = await scoreCustomers(who(c).tenantId);
  const count = (l: string) => all.filter((x) => x.level === l).length;
  return c.json({ customers: all.slice(0, 200), total: all.length, good: count('good'), watch: count('watch'), risk: count('risk') });
}));

crmSubscriptionsRouter.post('/customers/:key/plan', (c) => guarded(c, 'POST /crm-subscriptions/customers/:key/plan', async () => {
  const { tenantId } = who(c);
  const customer = (await scoreCustomers(tenantId)).find((x) => x.key === c.req.param('key'));
  if (!customer) throw new SubscriptionError('Customer not found', 404);
  const subs = rowsOf(await sharedDb.execute(sql`SELECT s.* FROM "crmSubscriptions" s WHERE s."tenantId" = ${tenantId} AND ${customerKey} = ${customer.key} AND s.status <> 'canceled'`));
  const plan = await retentionPlan(tenantId, customer, subs);
  return plan ? c.json(plan) : c.json({ error: 'The AI gave no usable answer. Try again.' }, 502);
}));

// ── One subscription ──────────────────────────────────────────

crmSubscriptionsRouter.get('/:id', (c) => guarded(c, 'GET /crm-subscriptions/:id', async () => {
  const { tenantId } = who(c);
  const s = await one(tenantId, c.req.param('id')!);
  const history = rowsOf(await sharedDb.execute(sql`SELECT id::int AS id, day::text AS day, kind, mrr::float8 AS mrr, previous::float8 AS previous, note FROM "crmSubscriptionEvents" WHERE "subscriptionId" = ${c.req.param('id')!} ORDER BY id DESC LIMIT 100`));
  return c.json({ ...s, history });
}));

crmSubscriptionsRouter.put('/:id', valid(terms), (c) => guarded(c, 'PUT /crm-subscriptions/:id', async () => {
  const { tenantId } = who(c);
  const b = c.req.valid('json');
  const id = c.req.param('id')!;
  await change(tenantId, id, async (tx, s) => {
    if (s['status'] === 'canceled') throw new SubscriptionError('This subscription has ended. Create a new one.');
    if (s['recurringInvoiceId']) {
      await mayInvoice(c);
      if (b.quantity * b.unitPrice <= 0) throw new SubscriptionError('Turn off billing before you make it free', 400);
    }
    const start = day(s['startOn'])!;
    const kept = b.termMonths === s['termMonths'] ? day(s['renewsOn']) : null;
    const renewsOn = b.termMonths ? (kept ?? nextRenewal(start, b.termMonths, today() > start ? today() : start)) : null;
    const next = { ...s, ...b };
    await tx.execute(sql`
      UPDATE "crmSubscriptions" SET name = ${b.name}, quantity = ${b.quantity}, "unitPrice" = ${b.unitPrice}, interval = ${b.interval}, "termMonths" = ${b.termMonths}, "renewsOn" = ${renewsOn}, "autoRenew" = ${b.autoRenew},
        "noticeDays" = ${b.noticeDays}, "ownerId" = ${b.ownerId || (s['ownerId'] as string | null)}, notes = ${b.notes ?? null}, "updatedAt" = now() WHERE id = ${id}
    `);
    if (s['status'] === 'active' && Math.abs(mrrOf(next) - mrrOf(s)) >= 0.005) await record(tx, s, 'changed', mrrOf(next), today());
  });
  return c.json(await one(tenantId, id));
}));

crmSubscriptionsRouter.delete('/:id', (c) => guarded(c, 'DELETE /crm-subscriptions/:id', async () => {
  const { tenantId } = who(c);
  await sharedDb.transaction(async (tx) => {
    const s = rowsOf(await tx.execute(sql`DELETE FROM "crmSubscriptions" WHERE id = ${c.req.param('id')!} AND "tenantId" = ${tenantId} RETURNING "recurringInvoiceId"`))[0];
    if (!s) throw new SubscriptionError('Subscription not found', 404);
    if (s['recurringInvoiceId']) {
      await mayInvoice(c);
      await tx.execute(sql`UPDATE "recurringInvoices" SET status = 'cancelled', "updatedAt" = now() WHERE id = ${s['recurringInvoiceId'] as string}::uuid`);
    }
  });
  return c.json({ success: true });
}));

const act = z.discriminatedUnion('action', [
  z.object({ action: z.literal('cancel'), on: date.nullish(), reason: z.string().trim().min(2, 'Say why the customer leaves').max(500) }),
  z.object({ action: z.enum(['keep', 'pause', 'resume', 'renew', 'stop_billing']) }),
  z.object({ action: z.literal('start_billing'), firstInvoiceOn: date.nullish() }),
]);

crmSubscriptionsRouter.post('/:id/action', valid(act), (c) => guarded(c, 'POST /crm-subscriptions/:id/action', async () => {
  const { tenantId } = who(c);
  const b = c.req.valid('json');
  const id = c.req.param('id')!;
  if (b.action === 'start_billing' || b.action === 'stop_billing') await mayInvoice(c);
  await change(tenantId, id, async (tx, s) => {
    const status = String(s['status']);
    if (b.action === 'cancel') return cancel(tx, s, b.on ?? null, b.reason);
    if (status === 'canceled') throw new SubscriptionError('This subscription has already ended');
    if (b.action === 'renew') return renew(tx, s);
    if (b.action === 'keep') {
      if (!s['cancelOn']) throw new SubscriptionError('No cancellation is planned');
      await tx.execute(sql`UPDATE "crmSubscriptions" SET "cancelOn" = NULL, "cancelReason" = NULL, "updatedAt" = now() WHERE id = ${id}`);
    } else if (b.action === 'pause' || b.action === 'resume') {
      const from = b.action === 'pause' ? 'active' : 'paused';
      if (status !== from) throw new SubscriptionError(b.action === 'pause' ? 'Only an active subscription can be paused' : 'This subscription is not paused');
      await tx.execute(sql`UPDATE "crmSubscriptions" SET status = ${b.action === 'pause' ? 'paused' : 'active'}, "updatedAt" = now() WHERE id = ${id}`);
      await record(tx, s, b.action === 'pause' ? 'paused' : 'resumed', b.action === 'pause' ? 0 : mrrOf(s), today());
    } else if (b.action === 'start_billing') {
      if (s['recurringInvoiceId']) throw new SubscriptionError('Billing is already on');
      const start = day(s['startOn'])!;
      await startBilling(tx, s, b.firstInvoiceOn && b.firstInvoiceOn >= today() ? b.firstInvoiceOn : nextPeriod(start, s['interval'] as Interval, today()));
    } else {
      if (!s['recurringInvoiceId']) throw new SubscriptionError('Billing is already off');
      await tx.execute(sql`UPDATE "recurringInvoices" SET status = 'cancelled', "updatedAt" = now() WHERE id = ${s['recurringInvoiceId'] as string}::uuid`);
      await tx.execute(sql`UPDATE "crmSubscriptions" SET "recurringInvoiceId" = NULL, "updatedAt" = now() WHERE id = ${id}`);
    }
  });
  return c.json(await one(tenantId, id));
}));
