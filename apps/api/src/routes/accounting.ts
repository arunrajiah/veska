import { Hono } from 'hono';
import { zValidator } from '@hono/zod-validator';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import type { TenantContext } from '../middleware/tenant-context.js';
import {
  STANDARD_ACCOUNTS, balanceSheet, balances, closedThrough, journalProblem, listAccounts, postJournal, profitAndLoss, type Balance,
} from '../lib/ledger.js';
import { bankRouter } from './bank.js';

type Row = Record<string, unknown>;
const rowsOf = (r: unknown): Row[] => (r as { rows?: Row[] }).rows ?? (r as Row[]) ?? [];
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD').refine((d) => !Number.isNaN(Date.parse(d)), 'Not a date');
const currency = z.string().regex(/^[A-Za-z]{3}$/).transform((s) => s.toUpperCase());
const today = () => new Date().toISOString().slice(0, 10);

/** Mounted under /finance, which needs invoices:read to look and invoices:write to post. */
export const accountingRouter = new Hono<{ Variables: TenantContext }>();
accountingRouter.route('/bank', bankRouter);

// Amounts leave the API in currency units, like everywhere else.
const units = (list: Balance[]) => list.map((b) => ({ ...b, debits: b.debits / 100, credits: b.credits / 100, balance: b.balance / 100 }));

async function defaultCurrency(db: TenantContext['tenantCtx']['db'], tenantId: string): Promise<string> {
  const row = rowsOf(await db.execute(sql`
    SELECT COALESCE(
      (SELECT currency FROM "ledgerEntries" WHERE "tenantId"::text = ${tenantId} GROUP BY 1 ORDER BY count(*) DESC LIMIT 1),
      (SELECT currency FROM "tenantSettings" WHERE "tenantId"::text = ${tenantId} LIMIT 1), 'USD') AS currency
  `))[0];
  return String(row?.['currency'] ?? 'USD');
}

// ── Accounts ──────────────────────────────────────────────────

accountingRouter.get('/accounts', async (c) => {
  const { db, tenantId } = c.get('tenantCtx');
  const used = rowsOf(await db.execute(sql`SELECT DISTINCT currency FROM "ledgerEntries" WHERE "tenantId"::text = ${tenantId} ORDER BY 1`));
  return c.json({
    accounts: await listAccounts(db, tenantId),
    currencies: used.map((r) => String(r['currency'])),
    defaultCurrency: await defaultCurrency(db, tenantId),
    closedThrough: await closedThrough(db, tenantId),
  });
});

accountingRouter.put('/accounts/:code', zValidator('json', z.object({
  name: z.string().trim().min(1).max(100),
  type: z.enum(['asset', 'liability', 'equity', 'income', 'expense']),
})), async (c) => {
  const { db, tenantId } = c.get('tenantCtx');
  const code = c.req.param('code');
  if (!/^\d{3,8}$/.test(code)) return c.json({ error: 'Account codes are 3 to 8 digits' }, 400);
  const body = c.req.valid('json');
  const existing = (await listAccounts(db, tenantId)).find((a) => a.code === code);
  if (existing && existing.type !== body.type) {
    const [inUse] = rowsOf(await db.execute(sql`SELECT 1 FROM "ledgerEntries" WHERE "tenantId"::text = ${tenantId} AND "accountCode" = ${code} LIMIT 1`));
    if (existing.standard || inUse) return c.json({ error: 'The type of this account cannot change' }, 409);
  }
  await db.execute(sql`
    INSERT INTO "ledgerAccounts" ("tenantId", code, name, type) VALUES (${tenantId}::uuid, ${code}, ${body.name}, ${body.type})
    ON CONFLICT ("tenantId", code) DO UPDATE SET name = EXCLUDED.name, type = EXCLUDED.type
  `);
  return c.json({ code, ...body, standard: existing?.standard ?? false });
});

accountingRouter.delete('/accounts/:code', async (c) => {
  const { db, tenantId } = c.get('tenantCtx');
  const code = c.req.param('code');
  if (STANDARD_ACCOUNTS.some(([std]) => std === code)) return c.json({ error: 'Standard accounts cannot be removed' }, 409);
  const [inUse] = rowsOf(await db.execute(sql`SELECT 1 FROM "ledgerEntries" WHERE "tenantId"::text = ${tenantId} AND "accountCode" = ${code} LIMIT 1`));
  if (inUse) return c.json({ error: 'This account has entries, so it cannot be removed' }, 409);
  await db.execute(sql`DELETE FROM "ledgerAccounts" WHERE "tenantId"::text = ${tenantId} AND code = ${code}`);
  return c.json({ success: true });
});

accountingRouter.put('/books/close', zValidator('json', z.object({ through: day.nullable() })), async (c) => {
  const { db, tenantId } = c.get('tenantCtx');
  const { through } = c.req.valid('json');
  if (through && through >= today()) return c.json({ error: 'You can only close days that are over' }, 400);
  await db.execute(sql`
    INSERT INTO "ledgerSettings" ("tenantId", "closedThrough") VALUES (${tenantId}::uuid, ${through}::date)
    ON CONFLICT ("tenantId") DO UPDATE SET "closedThrough" = EXCLUDED."closedThrough", "updatedAt" = now()
  `);
  return c.json({ closedThrough: through });
});

// ── Statements ────────────────────────────────────────────────

const rangeQuery = z.object({ from: day.optional(), to: day.optional(), currency: currency.optional() });

accountingRouter.get('/statements/profit-loss', zValidator('query', rangeQuery), async (c) => {
  const { db, tenantId } = c.get('tenantCtx');
  const q = c.req.valid('query');
  const from = q.from ?? `${today().slice(0, 4)}-01-01`;
  const to = q.to ?? today();
  const cur = q.currency ?? await defaultCurrency(db, tenantId);
  const s = profitAndLoss(await balances(db, tenantId, cur, { from, to }));
  return c.json({
    from, to, currency: cur, income: units(s.income), expenses: units(s.expenses),
    totalIncome: s.totalIncome / 100, totalExpenses: s.totalExpenses / 100, netProfit: s.netProfit / 100,
  });
});

accountingRouter.get('/statements/balance-sheet', zValidator('query', rangeQuery), async (c) => {
  const { db, tenantId } = c.get('tenantCtx');
  const q = c.req.valid('query');
  const to = q.to ?? today();
  const cur = q.currency ?? await defaultCurrency(db, tenantId);
  const s = balanceSheet(await balances(db, tenantId, cur, { to }));
  return c.json({
    asOf: to, currency: cur, assets: units(s.assets), liabilities: units(s.liabilities), equity: units(s.equity),
    earnings: s.earnings / 100, totalAssets: s.totalAssets / 100, totalLiabilities: s.totalLiabilities / 100,
    totalEquity: s.totalEquity / 100, balanced: s.balanced,
  });
});

accountingRouter.get('/statements/trial-balance', zValidator('query', rangeQuery), async (c) => {
  const { db, tenantId } = c.get('tenantCtx');
  const q = c.req.valid('query');
  const to = q.to ?? today();
  const cur = q.currency ?? await defaultCurrency(db, tenantId);
  // Each account on the side its net amount falls, as a trial balance is read.
  const rows = (await balances(db, tenantId, cur, { from: q.from, to })).map((b) => {
    const net = b.debits - b.credits;
    return { code: b.code, name: b.name, type: b.type, debit: Math.max(net, 0) / 100, credit: Math.max(-net, 0) / 100 };
  });
  const total = (k: 'debit' | 'credit') => Math.round(rows.reduce((n, r) => n + r[k], 0) * 100) / 100;
  return c.json({ from: q.from ?? null, to, currency: cur, rows, totalDebits: total('debit'), totalCredits: total('credit') });
});

/** What customers owe, by how late it is. Read from open invoices so each one can be opened. */
accountingRouter.get('/statements/receivables', async (c) => {
  const { db, tenantId } = c.get('tenantCtx');
  const rows = rowsOf(await db.execute(sql`
    SELECT i.*, GREATEST(0, current_date - i.due) AS late FROM (
      SELECT r.id, COALESCE(r.data->>'number', r.data->>'invoiceNumber') AS number, upper(COALESCE(r.data->>'currency', 'USD')) AS currency,
        COALESCE(NULLIF(r.data->>'customer_name', ''), ct.name, r.data->>'contactName', r.data->>'contactEmail', r.data->>'customer_id', 'Unknown') AS customer,
        "veskaDay"(r.data->>'due_date', r.data->>'dueDate', r."createdAt"::text) AS due,
        (COALESCE("veskaCents"(r.data->>'total'), "veskaCents"(r.data->>'amount'), 0) - COALESCE("veskaCents"(r.data->>'amount_paid'), 0)) AS cents
      FROM "entityRecords" r
      LEFT JOIN "crmContacts" ct ON ct."tenantId" = r."tenantId"::text AND ct.id = COALESCE(r.data->>'customer_id', r.data->>'contactId')
      WHERE r."tenantId"::text = ${tenantId} AND r."entityType" = 'Invoice' AND r."deletedAt" IS NULL
        AND r.data->>'status' IN ('sent', 'viewed', 'open', 'overdue', 'partially_paid')
        AND r.data->>'vendorId' IS NULL AND r.data->>'supplierId' IS NULL
    ) i WHERE i.cents > 0 ORDER BY i.due LIMIT 1000
  `));
  const buckets: Record<string, Record<string, number>> = {};
  const invoices = rows.map((r) => {
    const late = Number(r['late']);
    const bucket = late === 0 ? 'current' : late <= 30 ? '1-30' : late <= 60 ? '31-60' : late <= 90 ? '61-90' : '90+';
    const cur = String(r['currency']);
    const b = (buckets[cur] ??= { current: 0, '1-30': 0, '31-60': 0, '61-90': 0, '90+': 0, total: 0 });
    b[bucket]! += Number(r['cents']) / 100;
    b['total']! += Number(r['cents']) / 100;
    return { id: r['id'], number: r['number'], customer: r['customer'], currency: cur, due: String(r['due']).slice(0, 10), daysLate: late, bucket, balance: Number(r['cents']) / 100 };
  });
  return c.json({ buckets, invoices });
});

// ── Journal ───────────────────────────────────────────────────

const ledgerQuery = z.object({
  account_code: z.string().optional(),
  period_year: z.string().optional(),
  period_month: z.string().optional(),
  from: day.optional(),
  to: day.optional(),
  currency: currency.optional(),
  reference_id: z.string().uuid().optional(),
  limit: z.coerce.number().min(1).max(500).default(50),
  offset: z.coerce.number().min(0).default(0),
});

accountingRouter.get('/ledger', zValidator('query', ledgerQuery), async (c) => {
  const { db, tenantId } = c.get('tenantCtx');
  const q = c.req.valid('query');
  return c.json(rowsOf(await db.execute(sql`
    SELECT * FROM "ledgerEntries"
    WHERE "tenantId"::text = ${tenantId}
      ${q.account_code ? sql`AND "accountCode" = ${q.account_code}` : sql``}
      ${q.period_year ? sql`AND "periodYear" = ${q.period_year}` : sql``}
      ${q.period_month ? sql`AND "periodMonth" = ${q.period_month}` : sql``}
      ${q.from ? sql`AND "postedAt" >= ${q.from}::date` : sql``}
      ${q.to ? sql`AND "postedAt" < ${q.to}::date + 1` : sql``}
      ${q.currency ? sql`AND currency = ${q.currency}` : sql``}
      ${q.reference_id ? sql`AND "referenceId" = ${q.reference_id}::uuid` : sql``}
    ORDER BY "postedAt" DESC, "createdAt" DESC, "journalId", "debitAmount"::bigint DESC
    LIMIT ${q.limit} OFFSET ${q.offset}
  `)));
});

accountingRouter.get('/ledger/export', zValidator('query', rangeQuery), async (c) => {
  const { db, tenantId } = c.get('tenantCtx');
  const q = c.req.valid('query');
  const names = new Map((await listAccounts(db, tenantId)).map((a) => [a.code, a.name]));
  const rows = rowsOf(await db.execute(sql`
    SELECT "postedAt"::date::text AS day, "journalId", "accountCode", "debitAmount", "creditAmount", currency, description, "referenceType"
    FROM "ledgerEntries" WHERE "tenantId"::text = ${tenantId}
      ${q.from ? sql`AND "postedAt" >= ${q.from}::date` : sql``}
      ${q.to ? sql`AND "postedAt" < ${q.to}::date + 1` : sql``}
      ${q.currency ? sql`AND currency = ${q.currency}` : sql``}
    ORDER BY "postedAt", "journalId", "debitAmount"::bigint DESC
  `));
  // A leading = + - @ would run as a formula when the file is opened in a spreadsheet.
  const cell = (v: unknown) => `"${String(v ?? '').replace(/^[=+\-@\t\r]/, "'$&").replace(/"/g, '""')}"`;
  const csv = [
    'Date,Journal,Account,Account name,Debit,Credit,Currency,Description,Source',
    ...rows.map((r) => [
      r['day'], r['journalId'], r['accountCode'], names.get(String(r['accountCode'])) ?? '',
      (Number(r['debitAmount']) / 100).toFixed(2), (Number(r['creditAmount']) / 100).toFixed(2), r['currency'], r['description'], r['referenceType'] ?? 'Manual',
    ].map(cell).join(',')),
  ].join('\n');
  return c.body(csv, 200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="ledger-${today()}.csv"` });
});

accountingRouter.get('/ledger/balance', async (c) => {
  const { db, tenantId } = c.get('tenantCtx');
  const month = today().slice(0, 7);
  const rows = rowsOf(await db.execute(sql`
    SELECT "accountCode", currency, sum("debitAmount"::bigint)::text AS "totalDebits", sum("creditAmount"::bigint)::text AS "totalCredits"
    FROM "ledgerEntries" WHERE "tenantId"::text = ${tenantId} AND "periodYear" = ${month.slice(0, 4)} AND "periodMonth" = ${month.slice(5)}
    GROUP BY 1, 2 ORDER BY 1
  `));
  return c.json({ period_year: month.slice(0, 4), period_month: month.slice(5), balances: rows });
});

accountingRouter.post('/journal', zValidator('json', z.object({
  entries: z.array(z.object({
    account_code: z.string().min(1),
    debit_amount: z.number().nonnegative().max(1e11).default(0),
    credit_amount: z.number().nonnegative().max(1e11).default(0),
    description: z.string().max(500).optional(),
  })).min(2).max(200),
  description: z.string().trim().min(1).max(500),
  currency: currency.default('USD'),
  posted_at: z.string().optional(),
})), async (c) => {
  const { db, tenantId, identityId } = c.get('tenantCtx');
  const body = c.req.valid('json');
  const on = day.safeParse((body.posted_at ?? today()).slice(0, 10));
  if (!on.success) return c.json({ error: 'posted_at must be a date' }, 400);
  const lines = body.entries.map((e) => ({
    accountCode: e.account_code, debit: Math.round(e.debit_amount * 100), credit: Math.round(e.credit_amount * 100), description: e.description,
  }));
  const codes = new Set((await listAccounts(db, tenantId)).map((a) => a.code));
  const problem = journalProblem(lines, codes, on.data, await closedThrough(db, tenantId));
  if (problem) return c.json({ error: problem }, 422);
  const id = await postJournal(db, tenantId, { lines, currency: body.currency, day: on.data, description: body.description, createdBy: identityId });
  return c.json({ journal_id: id }, 201);
});

/** Entries are never edited, so undoing one posts its mirror image today. */
accountingRouter.post('/journal/:id/reverse', async (c) => {
  const { db, tenantId, identityId } = c.get('tenantCtx');
  const journalId = c.req.param('id');
  const rows = rowsOf(await db.execute(sql`SELECT * FROM "ledgerEntries" WHERE "tenantId"::text = ${tenantId} AND "journalId"::text = ${journalId}`));
  const first = rows[0];
  if (!first) return c.json({ error: 'Journal not found' }, 404);
  if (first['source'] !== 'manual') return c.json({ error: 'This entry follows a document. Change or void the document instead.' }, 409);
  const [onBank] = rowsOf(await db.execute(sql`
    SELECT 1 FROM "bankMatches" m JOIN "ledgerEntries" e ON e.id = m."entryId" WHERE e."tenantId"::text = ${tenantId} AND e."journalId"::text = ${journalId} LIMIT 1
  `));
  if (onBank) return c.json({ error: 'This entry belongs to a bank line. Undo it on the Bank page instead.' }, 409);
  const marker = `Reversal of ${journalId}`;
  const [done] = rowsOf(await db.execute(sql`SELECT 1 FROM "ledgerEntries" WHERE "tenantId"::text = ${tenantId} AND description = ${marker} LIMIT 1`));
  if (done) return c.json({ error: 'This journal has already been reversed' }, 409);
  const id = await postJournal(db, tenantId, {
    lines: rows.map((r) => ({ accountCode: String(r['accountCode']), debit: Number(r['creditAmount']), credit: Number(r['debitAmount']) })),
    currency: String(first['currency']), day: today(), description: marker, createdBy: identityId,
  });
  return c.json({ journal_id: id }, 201);
});
