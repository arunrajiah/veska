import { sql } from 'drizzle-orm';
import { getExchangeRates } from '../services/exchange-rates.service.js';

/** The SQL side of invoice-money.ts, for totals over many records. All expect "entityRecords" as the only source of `data`. */

/** Invoices keep their worth in `total`; expenses and older invoices in `amount`. */
export const TOTAL = sql`COALESCE("veskaCents"(data->>'total'), "veskaCents"(data->>'amount'), 0) / 100.0`;
const PAID = sql`COALESCE("veskaCents"(data->>'amount_paid'), CASE WHEN data->>'status' = 'paid' THEN COALESCE("veskaCents"(data->>'total'), "veskaCents"(data->>'amount')) END, 0) / 100.0`;
export const OWED = sql`(${TOTAL} - ${PAID})`;

/** The same rule the ledger uses. The customer has it: not a draft, not waiting for approval, not cancelled. */
export const ISSUED = sql`data->>'status' IN ('sent', 'viewed', 'open', 'overdue', 'partially_paid', 'paid')`;
export const OPEN = sql`(data->>'status' IN ('sent', 'viewed', 'open', 'overdue', 'partially_paid') AND ${OWED} > 0)`;
export const OVERDUE = sql`(${OPEN} AND "veskaDay"(data->>'due_date', data->>'dueDate') < current_date)`;

/** The day a record belongs to. */
export const DAY = sql`"veskaDay"(data->>'issue_date', data->>'issuedAt', data->>'date', data->>'issueDate', "createdAt"::text)`;

/** Turns an amount in the record's own currency into US dollars, so different currencies can be added up. */
export async function usdConverter() {
  const rates = JSON.stringify(await getExchangeRates());
  return (amount: ReturnType<typeof sql>) =>
    sql`(${amount}) / COALESCE(NULLIF((${rates}::jsonb->>COALESCE(data->>'currency', 'USD'))::numeric, 0), 1)`;
}

/**
 * Every payment received, as rows of (day, amount in US dollars). Money that was recorded
 * before payments were listed one by one shows up on the day the invoice was paid.
 */
export async function invoicePayments(tenantId: string) {
  const usd = await usdConverter();
  return sql`(
    SELECT p.day, ${usd(sql`p.amount`)} AS amount
    FROM "entityRecords" r
    CROSS JOIN LATERAL (
      SELECT CASE WHEN jsonb_typeof(r.data->'payments') = 'array' THEN r.data->'payments' ELSE '[]'::jsonb END AS list
    ) l
    CROSS JOIN LATERAL (
      SELECT "veskaDay"(e->>'date', r."updatedAt"::text) AS day, COALESCE("veskaCents"(e->>'amount'), 0) / 100.0 AS amount
      FROM jsonb_array_elements(l.list) e
      UNION ALL
      SELECT "veskaDay"(r.data->>'paid_at', r.data->>'payment_date', r."updatedAt"::text),
             ${PAID} - COALESCE((SELECT SUM("veskaCents"(e->>'amount')) FROM jsonb_array_elements(l.list) e), 0) / 100.0
    ) p
    WHERE r."tenantId" = ${tenantId} AND r."entityType" = 'Invoice' AND r."deletedAt" IS NULL AND p.amount > 0
  )`;
}
