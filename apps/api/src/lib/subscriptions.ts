/** Subscriptions: what customers pay again and again, how that changes, and when it renews. */
import { sql } from 'drizzle-orm';
import { sharedDb, sharedQueueService } from '../shared.js';
import { convertAmount, getExchangeRates } from '../services/exchange-rates.service.js';
import { notifyEvent } from './notify.js';

export type Row = Record<string, unknown>;
export const rowsOf = (r: unknown): Row[] => (r as { rows?: Row[] }).rows ?? (r as Row[]) ?? [];
export class SubscriptionError extends Error {
  constructor(message: string, readonly status: 400 | 403 | 404 | 409 = 409) {
    super(message);
  }
}
export type Interval = 'weekly' | 'monthly' | 'quarterly' | 'annually';
type Tx = Parameters<Parameters<typeof sharedDb.transaction>[0]>[0];

const PER_MONTH: Record<Interval, number> = { weekly: 52 / 12, monthly: 1, quarterly: 1 / 3, annually: 1 / 12 };
export const cents = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
export const periodAmount = (s: Row) => cents(Number(s['quantity']) * Number(s['unitPrice']));
export const mrrOf = (s: Row) => periodAmount(s) * PER_MONTH[s['interval'] as Interval];

// ── Dates (YYYY-MM-DD) ────────────────────────────────────────

export const today = () => new Date().toISOString().slice(0, 10);
export const day = (v: unknown): string | null => (v == null ? null : v instanceof Date ? v.toISOString().slice(0, 10) : String(v).slice(0, 10));
/** Always counted from the first day, so the 31st comes back after a short month. */
export function addMonths(start: string, months: number): string {
  const d = new Date(`${start}T00:00:00Z`);
  const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + months + 1, 0));
  last.setUTCDate(Math.min(d.getUTCDate(), last.getUTCDate()));
  return last.toISOString().slice(0, 10);
}
const addDays = (start: string, n: number) => new Date(Date.parse(`${start}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

/** The first period start on or after `from`. */
export function nextPeriod(start: string, interval: Interval, from: string): string {
  if (start >= from) return start;
  if (interval === 'weekly') return addDays(start, Math.ceil((Date.parse(from) - Date.parse(start)) / (7 * 86_400_000)) * 7);
  const step = { monthly: 1, quarterly: 3, annually: 12 }[interval];
  for (let n = step; ; n += step) if (addMonths(start, n) >= from) return addMonths(start, n);
}
/** The first end of a term after `after`. */
export function nextRenewal(start: string, term: number, after: string): string {
  for (let n = term; ; n += term) if (addMonths(start, n) > after) return addMonths(start, n);
}

// ── Changes ───────────────────────────────────────────────────

const lastMrr = async (tx: Tx, id: string): Promise<number> =>
  Number(rowsOf(await tx.execute(sql`SELECT mrr FROM "crmSubscriptionEvents" WHERE "subscriptionId" = ${id} ORDER BY id DESC LIMIT 1`))[0]?.['mrr'] ?? 0);

/** Days never go back, or an ending noticed late would sort before the last change and be undone by it. */
export async function record(tx: Tx, s: Row, kind: string, mrr: number, on: string, note: string | null = null): Promise<void> {
  const id = String(s['id']);
  await tx.execute(sql`
    INSERT INTO "crmSubscriptionEvents" ("tenantId", "subscriptionId", day, kind, mrr, previous, currency, note)
    VALUES (${s['tenantId'] as string}, ${id}, GREATEST(${on}::date, (SELECT max(day) FROM "crmSubscriptionEvents" WHERE "subscriptionId" = ${id})), ${kind}, ${mrr.toFixed(4)}, ${(await lastMrr(tx, id)).toFixed(4)}, ${s['currency'] as string}, ${note})
  `);
}

/** The day after which nothing is billed: a planned cancellation, or the end of a term that does not renew. */
const endOf = (s: Row): string | null => [day(s['cancelOn']), s['autoRenew'] ? null : day(s['renewsOn'])].filter((x): x is string => !!x).sort()[0] ?? null;

/** Brings the recurring invoice in line with the subscription. Runs after every change. */
export async function syncBilling(tx: Tx, id: string): Promise<void> {
  const s = rowsOf(await tx.execute(sql`
    SELECT s.*, COALESCE(co.name, c.company, c.name) AS "customerName", c.email FROM "crmSubscriptions" s
    LEFT JOIN "crmContacts" c ON c.id = s."contactId" LEFT JOIN "crmCompanies" co ON co.id = s."companyId" WHERE s.id = ${id}
  `))[0];
  if (!s?.['recurringInvoiceId']) return;
  const end = endOf(s);
  const state = s['status'] === 'canceled' ? 'cancelled' : s['status'] === 'paused' ? 'paused' : 'active';
  const amount = periodAmount(s);
  const data = {
    customerName: s['customerName'] ?? s['name'], ...(s['email'] ? { customerEmail: s['email'] } : {}), amount, currency: s['currency'],
    lineItems: [{ description: s['name'], quantity: Number(s['quantity']), unit_price: Number(s['unitPrice']) }],
  };
  await tx.execute(sql`
    UPDATE "recurringInvoices" SET name = ${s['name'] as string}, frequency = ${s['interval'] as string}, "templateData" = "templateData" || ${JSON.stringify(data)}::jsonb,
      "nextRunDate" = GREATEST("nextRunDate", current_date), "endDate" = ${end ? addDays(end, -1) : null}::date, "updatedAt" = now(),
      status = CASE WHEN ${state} = 'active' AND GREATEST("nextRunDate", current_date) >= ${end}::date THEN 'cancelled' ELSE ${state} END
    WHERE id = ${s['recurringInvoiceId'] as string}::uuid
  `);
}

export async function startBilling(tx: Tx, s: Row, firstInvoice: string): Promise<void> {
  if (periodAmount(s) <= 0) throw new SubscriptionError('A free subscription has nothing to invoice', 400);
  const start = day(s['startOn'])!;
  const r = rowsOf(await tx.execute(sql`
    INSERT INTO "recurringInvoices" ("tenantId", name, "templateData", frequency, "startDate", "nextRunDate")
    VALUES (${s['tenantId'] as string}, ${s['name'] as string}, '{}'::jsonb, ${s['interval'] as string}, ${start}, ${firstInvoice}) RETURNING id
  `))[0]!;
  await tx.execute(sql`UPDATE "crmSubscriptions" SET "recurringInvoiceId" = ${r['id'] as string}::uuid WHERE id = ${s['id'] as string}`);
  await syncBilling(tx, String(s['id']));
}

const cancelNow = async (tx: Tx, s: Row, on: string, reason: string | null) => {
  await tx.execute(sql`UPDATE "crmSubscriptions" SET status = 'canceled', "canceledOn" = ${on}, "cancelOn" = NULL, "cancelReason" = COALESCE(${reason}, "cancelReason"), "updatedAt" = now() WHERE id = ${s['id'] as string}`);
  if (s['status'] !== 'upcoming') await record(tx, s, 'canceled', 0, on, reason ?? (s['cancelReason'] as string | null));
  await syncBilling(tx, String(s['id']));
};

/** Locks a subscription, runs a change and keeps the billing in step. */
export async function change(tenantId: string, id: string, fn: (tx: Tx, s: Row) => Promise<void>): Promise<void> {
  await sharedDb.transaction(async (tx) => {
    const s = rowsOf(await tx.execute(sql`SELECT * FROM "crmSubscriptions" WHERE id = ${id} AND "tenantId" = ${tenantId} FOR UPDATE`))[0];
    if (!s) throw new SubscriptionError('Subscription not found', 404);
    await fn(tx, s);
    await syncBilling(tx, id);
  });
}

export async function cancel(tx: Tx, s: Row, on: string | null, reason: string): Promise<void> {
  if (s['status'] === 'canceled') throw new SubscriptionError('This subscription has already ended');
  const now = today();
  if (on && on < now) throw new SubscriptionError('Choose today or a later day', 400);
  if (!on || on === now || s['status'] === 'upcoming') return cancelNow(tx, s, now, reason);
  await tx.execute(sql`UPDATE "crmSubscriptions" SET "cancelOn" = ${on}, "cancelReason" = ${reason}, "updatedAt" = now() WHERE id = ${s['id'] as string}`);
}

/** Moves the end of the term on, from the old end, so no day is lost or given away. */
export async function renew(tx: Tx, s: Row): Promise<void> {
  if (!s['termMonths'] || !s['renewsOn']) throw new SubscriptionError('This subscription has no fixed term');
  if (!['active', 'paused'].includes(String(s['status']))) throw new SubscriptionError('Only a running subscription can be renewed');
  const end = day(s['renewsOn'])!;
  await tx.execute(sql`UPDATE "crmSubscriptions" SET "renewsOn" = ${nextRenewal(day(s['startOn'])!, Number(s['termMonths']), end)}, "cancelOn" = NULL, "cancelReason" = NULL, "updatedAt" = now() WHERE id = ${s['id'] as string}`);
  await record(tx, s, 'renewed', await lastMrr(tx, String(s['id'])), today());
}

/** One round for all workspaces: starts, ends and renews what is due, and warns before a renewal. */
export async function runSubscriptions(opts: { tenantId?: string } = {}): Promise<{ started: number; ended: number; renewed: number; warned: number }> {
  const only = opts.tenantId ?? null;
  const now = today();
  const n = { started: 0, ended: 0, renewed: 0, warned: 0 };
  const due = rowsOf(await sharedDb.execute(sql`
    SELECT id, "tenantId" FROM "crmSubscriptions" WHERE (${only}::text IS NULL OR "tenantId" = ${only}) AND (
      (status = 'upcoming' AND "startOn" <= ${now}::date) OR (status IN ('active', 'paused') AND ("cancelOn" <= ${now}::date OR "renewsOn" <= ${now}::date))) LIMIT 5000
  `));
  for (const d of due) {
    await change(String(d['tenantId']), String(d['id']), async (tx, s) => {
      const [cancelOn, renewsOn, start] = [day(s['cancelOn']), day(s['renewsOn']), day(s['startOn'])!];
      if (s['status'] === 'upcoming') {
        if (start > now) return;
        await tx.execute(sql`UPDATE "crmSubscriptions" SET status = 'active', "updatedAt" = now() WHERE id = ${s['id'] as string}`);
        await record(tx, s, 'started', mrrOf(s), start);
        n.started++;
      } else if (cancelOn && cancelOn <= now) {
        await cancelNow(tx, s, cancelOn, null);
        n.ended++;
      } else if (renewsOn && renewsOn <= now && !s['autoRenew']) {
        await cancelNow(tx, s, renewsOn, 'Term ended without a renewal');
        n.ended++;
      } else if (renewsOn && renewsOn <= now && s['status'] === 'active') {
        await tx.execute(sql`UPDATE "crmSubscriptions" SET "renewsOn" = ${nextRenewal(start, Number(s['termMonths']), now)}, "updatedAt" = now() WHERE id = ${s['id'] as string}`);
        await record(tx, s, 'renewed', await lastMrr(tx, String(s['id'])), renewsOn);
        n.renewed++;
      }
    }).catch((err: unknown) => console.error(`[subscriptions] ${String(d['id'])} failed:`, err instanceof Error ? err.message : err));
  }

  // "noticedFor" holds the renewal day the warning was about, so each term is announced once.
  const soon = rowsOf(await sharedDb.execute(sql`
    UPDATE "crmSubscriptions" SET "noticedFor" = "renewsOn" WHERE status = 'active' AND "cancelOn" IS NULL AND (${only}::text IS NULL OR "tenantId" = ${only})
      AND "renewsOn" - "noticeDays" <= ${now}::date AND "renewsOn" > ${now}::date AND "noticedFor" IS DISTINCT FROM "renewsOn" RETURNING *
  `));
  for (const s of soon) {
    try {
      const tenantId = String(s['tenantId']);
      const who = rowsOf(await sharedDb.execute(sql`
        SELECT COALESCE(co.name, c.name) AS name, c."ownerId" FROM (SELECT 1) x LEFT JOIN "crmContacts" c ON c.id = ${(s['contactId'] as string) ?? null} LEFT JOIN "crmCompanies" co ON co.id = ${(s['companyId'] as string) ?? null}
      `))[0];
      const on = day(s['renewsOn'])!;
      const title = `${String(who?.['name'] ?? 'Customer')}: ${String(s['name'])} ${s['autoRenew'] ? 'renews' : 'ends'} on ${on}`;
      await sharedDb.execute(sql`
        INSERT INTO "crmActivities" ("tenantId", type, subject, "contactId", "ownerId", "dueAt", metadata)
        VALUES (${tenantId}, 'task', ${title}, ${(s['contactId'] as string) ?? null}, ${(s['ownerId'] as string) ?? (who?.['ownerId'] as string) ?? null}, now() + interval '3 days', ${JSON.stringify({ subscriptionId: s['id'] })}::jsonb)
      `);
      await sharedQueueService.enqueue('workflow.trigger', { tenantId, workflowName: 'renewal_due', context: { contactId: s['contactId'], subscriptionId: s['id'], subscription: s['name'], renewsOn: on, autoRenew: s['autoRenew'] } } as never).catch(() => undefined);
      await notifyEvent(tenantId, 'crm.renewal_due', { title, text: s['autoRenew'] ? 'Check in with the customer before it renews.' : 'It stops unless you renew it.', link: '/dashboard/crm/subscriptions' });
      n.warned++;
    } catch (err) {
      console.error('[subscriptions] renewal warning failed:', err instanceof Error ? err.message : err);
    }
  }
  return n;
}

// ── Figures ───────────────────────────────────────────────────

export interface Movement { customer: string; day: string; subscription: string; mrr: number }
export interface Month { month: string; mrr: number; new: number; expansion: number; contraction: number; churn: number }

/**
 * Recurring revenue by month, worked out per customer: a second subscription is an expansion,
 * and a customer counts as lost only when nothing is left. Movements must be in order.
 */
export function revenueByMonth(moves: Movement[], now: string, months = 12): { months: Month[]; at: (day: string) => Map<string, number> } {
  const at = (until: string) => {
    const bySub = new Map<string, Movement>();
    for (const m of moves) if (m.day <= until) bySub.set(m.subscription, m);
    const out = new Map<string, number>();
    for (const m of bySub.values()) if (m.mrr > 0) out.set(m.customer, (out.get(m.customer) ?? 0) + m.mrr);
    return out;
  };
  const first = `${now.slice(0, 7)}-01`;
  let before = at(addDays(addMonths(first, 1 - months), -1));
  const list: Month[] = [];
  for (let i = months - 1; i >= 0; i--) {
    const start = addMonths(first, -i);
    const end = addDays(addMonths(start, 1), -1);
    const after = at(end > now ? now : end);
    const m: Month = { month: start.slice(0, 7), mrr: 0, new: 0, expansion: 0, contraction: 0, churn: 0 };
    for (const key of new Set([...before.keys(), ...after.keys()])) {
      const [a, b] = [before.get(key) ?? 0, after.get(key) ?? 0];
      m.mrr += b;
      if (!a) m.new += b;
      else if (!b) m.churn += a;
      else if (b > a) m.expansion += b - a;
      else m.contraction += a - b;
    }
    for (const k of ['mrr', 'new', 'expansion', 'contraction', 'churn'] as const) m[k] = cents(m[k]);
    list.push(m);
    before = after;
  }
  return { months: list, at };
}

/** One customer is a company, or a person without one. */
export const customerKey = sql`COALESCE('company:' || s."companyId", 'contact:' || s."contactId", 'subscription:' || s.id)`;

export async function overview(tenantId: string) {
  const rows = rowsOf(await sharedDb.execute(sql`
    SELECT ${customerKey} AS customer, e."subscriptionId", e.day::text AS day, e.mrr, e.currency FROM "crmSubscriptionEvents" e JOIN "crmSubscriptions" s ON s.id = e."subscriptionId"
    WHERE e."tenantId" = ${tenantId} ORDER BY e.day, e.id
  `));
  const used = new Set(rows.map((r) => String(r['currency'])));
  const currency = used.size === 1 ? [...used][0]! : 'USD';
  const rates = used.size > 1 ? await getExchangeRates() : {};
  const moves = rows.map((r) => ({ customer: String(r['customer']), subscription: String(r['subscriptionId']), day: String(r['day']), mrr: used.size > 1 ? convertAmount(Number(r['mrr']), String(r['currency']), currency, rates) : Number(r['mrr']) }));
  const now = today();
  const { months, at } = revenueByMonth(moves, now);
  const sum = (m: Map<string, number>) => [...m.values()].reduce((a, b) => a + b, 0);
  const current = at(now);
  const month = at(addDays(now, -30));
  const year = at(addMonths(now, -12));
  const kept = (then: Map<string, number>) => [...then.keys()].reduce((n, k) => n + (current.get(k) ?? 0), 0);
  const lost = [...month.keys()].filter((k) => !current.has(k)).length;
  const share = (n: number, of: number) => (of ? Math.round((n / of) * 1000) / 10 : null);
  return {
    currency, mixed: used.size > 1, mrr: cents(sum(current)), arr: cents(sum(current) * 12), customers: current.size, average: current.size ? cents(sum(current) / current.size) : 0,
    churn30: share(lost, month.size), lost30: lost, retention12: share(kept(year), sum(year)), months,
  };
}
