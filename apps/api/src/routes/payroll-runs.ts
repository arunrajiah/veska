import { Hono } from 'hono';
import { zValidator } from '@hono/zod-validator';
import { z } from 'zod';
import { sql } from 'drizzle-orm';
import { sharedDb } from '../shared.js';
import type { TenantContext } from '../middleware/tenant-context.js';
import { handleRouteError } from '../lib/api-error.js';
import { companyName } from '../lib/company.js';

export const payrollRunsRouter = new Hono<{ Variables: TenantContext }>();

// ── Helpers ────────────────────────────────────────────────────

/** The period dates go out as plain days, so no time zone can shift them. */
const RUN = sql`*, "periodStart"::text AS "periodStart", "periodEnd"::text AS "periodEnd"`;

const PERIODS_PER_YEAR: Record<string, number> = { monthly: 12, 'bi-weekly': 26, weekly: 52 };

const cents = (n: number) => Math.round(n * 100) / 100;

/** A salary is a yearly amount. For hourly staff it is the rate per hour. */
function computeGrossPay(emp: Record<string, unknown>, period: string, hoursWorked: number): number {
  const salary = Number(emp['salary'] ?? 0) || 0;
  // Older records have no pay type. Nobody earns under 200 a year, so that is an hourly rate.
  const hourly = emp['pay_type'] ? emp['pay_type'] === 'hourly' : salary < 200;
  return cents(hourly ? hoursWorked * salary : salary / (PERIODS_PER_YEAR[period] ?? 12));
}

type Deductions = { taxDeduction: number; socialSecurity: number; medicare: number; otherDeductions: number };
const DEDUCTIONS = ['taxDeduction', 'socialSecurity', 'medicare', 'otherDeductions'] as const;

/**
 * Tax and other withholding depend on the country and on each person, so they are never guessed.
 * They start at zero, are entered per employee, and survive a recalculation.
 */
async function buildPayrollItems(
  tenantId: string,
  runId: string,
  period: string,
  periodStart: string,
  periodEnd: string,
  currency: string,
) {
  const entered = new Map<string, Deductions>();
  const existing = await sharedDb.execute(sql`
    SELECT "employeeId", "taxDeduction", "socialSecurity", medicare, "otherDeductions"
    FROM "payrollItems" WHERE "runId" = ${runId} AND "tenantId" = ${tenantId}
  `);
  for (const row of existing.rows as Array<Record<string, unknown>>) {
    entered.set(
      String(row['employeeId']),
      Object.fromEntries(DEDUCTIONS.map((k) => [k, Number(row[k] ?? 0)])) as Deductions,
    );
  }

  // Someone paid in another currency belongs in a run of that currency.
  const empResult = await sharedDb.execute(sql`
    SELECT id, data
    FROM "entityRecords"
    WHERE "tenantId" = ${tenantId}
      AND lower("entityType") = 'employee'
      AND data->>'status' = 'active'
      AND "deletedAt" IS NULL
      AND upper(COALESCE(NULLIF(data->>'currency', ''), ${currency}::text)) = ${currency}
  `);

  type EmpRow = { id: string; data: Record<string, unknown> };
  const items: Array<Record<string, unknown>> = [];

  for (const emp of empResult.rows as EmpRow[]) {
    const d = emp.data;
    const employeeId = String(emp.id);
    const fullName = [d['first_name'] ?? d['firstName'], d['last_name'] ?? d['lastName']].filter(Boolean).join(' ');
    const employeeName = fullName || String(d['name'] ?? d['fullName'] ?? 'Unknown');

    // Hours count once they are approved on the time screens
    const hoursResult = await sharedDb.execute(sql`
      SELECT COALESCE(SUM((data->>'hours')::numeric), 0) AS hours
      FROM "entityRecords"
      WHERE "tenantId" = ${tenantId}
        AND "entityType" = 'TimeEntry'
        AND "deletedAt" IS NULL
        AND data->>'employee_id' = ${employeeId}
        AND data->>'status' = 'approved'
        AND left(data->>'date', 10) BETWEEN ${periodStart} AND ${periodEnd}
    `);
    const hoursWorked = Number((hoursResult.rows[0] as { hours: string } | undefined)?.hours ?? 0);

    const grossPay = computeGrossPay(d, period, hoursWorked);
    const deductions = entered.get(employeeId) ?? { taxDeduction: 0, socialSecurity: 0, medicare: 0, otherDeductions: 0 };
    const totalDeductions = cents(DEDUCTIONS.reduce((n, k) => n + deductions[k], 0));

    items.push({
      tenantId,
      runId,
      employeeId,
      employeeName,
      employeeEmail: d['email'] ? String(d['email']) : null,
      baseSalary: Number(d['salary'] ?? 0) || 0,
      hoursWorked: hoursWorked > 0 ? hoursWorked : null,
      overtimeHours: 0,
      grossPay,
      ...deductions,
      totalDeductions,
      netPay: cents(grossPay - totalDeductions),
    });
  }

  return items;
}

async function insertItemsAndUpdateTotals(
  tenantId: string,
  runId: string,
  items: Array<Record<string, unknown>>,
) {
  // Insert all items
  for (const item of items) {
    await sharedDb.execute(sql`
      INSERT INTO "payrollItems" (
        "tenantId", "runId", "employeeId", "employeeName", "employeeEmail",
        "baseSalary", "hoursWorked", "overtimeHours", "grossPay",
        "taxDeduction", "socialSecurity", medicare, "otherDeductions",
        "totalDeductions", "netPay"
      ) VALUES (
        ${item['tenantId'] as string},
        ${item['runId'] as string},
        ${item['employeeId'] as string},
        ${item['employeeName'] as string},
        ${item['employeeEmail'] as string | null},
        ${item['baseSalary'] as number},
        ${item['hoursWorked'] as number | null},
        ${item['overtimeHours'] as number},
        ${item['grossPay'] as number},
        ${item['taxDeduction'] as number},
        ${item['socialSecurity'] as number},
        ${item['medicare'] as number},
        ${item['otherDeductions'] as number},
        ${item['totalDeductions'] as number},
        ${item['netPay'] as number}
      )
    `);
  }

  await updateRunTotals(tenantId, runId);
}

async function updateRunTotals(tenantId: string, runId: string) {
  await sharedDb.execute(sql`
    UPDATE "payrollRuns"
    SET
      "totalGross"      = (SELECT COALESCE(SUM("grossPay"), 0) FROM "payrollItems" WHERE "runId" = ${runId} AND "tenantId" = ${tenantId}),
      "totalDeductions" = (SELECT COALESCE(SUM("totalDeductions"), 0) FROM "payrollItems" WHERE "runId" = ${runId} AND "tenantId" = ${tenantId}),
      "totalNet"        = (SELECT COALESCE(SUM("netPay"), 0) FROM "payrollItems" WHERE "runId" = ${runId} AND "tenantId" = ${tenantId}),
      "employeeCount"   = (SELECT COUNT(*) FROM "payrollItems" WHERE "runId" = ${runId} AND "tenantId" = ${tenantId}),
      "updatedAt"       = now()
    WHERE id = ${runId} AND "tenantId" = ${tenantId}
  `);
}

// ── Summary (must be before /:id) ─────────────────────────────

payrollRunsRouter.get('/summary', async (c) => {
  try {
    const { tenantId } = c.get('tenantCtx');
    const currentYear = new Date().getFullYear();

    const monthlyResult = await sharedDb.execute(sql`
      SELECT
        EXTRACT(MONTH FROM r."periodStart")::int AS month,
        COALESCE(SUM(i."grossPay"), 0) AS "totalGross",
        COUNT(DISTINCT i."employeeId") AS headcount
      FROM "payrollRuns" r
      JOIN "payrollItems" i ON i."runId" = r.id AND i."tenantId" = r."tenantId"
      WHERE r."tenantId" = ${tenantId}
        AND r.status = 'paid'
        AND EXTRACT(YEAR FROM r."periodStart") = ${currentYear}
      GROUP BY 1
      ORDER BY 1
    `);

    const ytdResult = await sharedDb.execute(sql`
      SELECT COALESCE(SUM(i."grossPay"), 0) AS "ytdTotal"
      FROM "payrollRuns" r
      JOIN "payrollItems" i ON i."runId" = r.id AND i."tenantId" = r."tenantId"
      WHERE r."tenantId" = ${tenantId}
        AND r.status = 'paid'
        AND EXTRACT(YEAR FROM r."periodStart") = ${currentYear}
    `);

    type MonthRow = { month: number; totalGross: string; headcount: string };
    const byMonth = (monthlyResult.rows as MonthRow[]).map((r) => ({
      month: r.month,
      totalGross: Number(r.totalGross),
      headcount: Number(r.headcount),
    }));

    const ytdTotal = Number((ytdResult.rows[0] as { ytdTotal: string } | undefined)?.ytdTotal ?? 0);

    return c.json({ byMonth, ytdTotal, year: currentYear });
  } catch (err) {
    return handleRouteError(c, err, 'GET /payroll-runs/summary');
  }
});

// ── List runs ──────────────────────────────────────────────────

const listRunsQuerySchema = z.object({
  status: z.string().optional(),
  year: z.coerce.number().int().min(2000).max(2100).optional(),
  limit: z.coerce.number().min(1).max(100).default(50),
  offset: z.coerce.number().min(0).default(0),
});

payrollRunsRouter.get('/', zValidator('query', listRunsQuerySchema), async (c) => {
  try {
    const { tenantId } = c.get('tenantCtx');
    const { status, year: yearNum } = c.req.valid('query');

    const result = await sharedDb.execute(sql`
      SELECT ${RUN}
      FROM "payrollRuns"
      WHERE "tenantId" = ${tenantId}
        AND (${status ?? null}::text IS NULL OR status = ${status ?? null})
        AND (${yearNum ?? null}::text IS NULL OR EXTRACT(YEAR FROM "periodStart") = ${yearNum ?? null}::integer)
      ORDER BY "createdAt" DESC
    `);

    return c.json(result.rows);
  } catch (err) {
    return handleRouteError(c, err, 'GET /payroll-runs');
  }
});

// ── Create run ─────────────────────────────────────────────────

const createRunSchema = z.object({
  name: z.string().min(1),
  period: z.enum(['monthly', 'bi-weekly', 'weekly']),
  periodStart: z.string().date(),
  periodEnd: z.string().date(),
  currency: z.string().length(3).toUpperCase().default('USD'),
  notes: z.string().optional(),
}).refine((r) => r.periodEnd >= r.periodStart, { message: 'The period must end after it starts', path: ['periodEnd'] });

payrollRunsRouter.post('/', zValidator('json', createRunSchema), async (c) => {
  try {
    const { tenantId } = c.get('tenantCtx');
    const body = c.req.valid('json');

    // Create the run record
    const runResult = await sharedDb.execute(sql`
      INSERT INTO "payrollRuns" (
        "tenantId", name, period, "periodStart", "periodEnd", currency, notes
      ) VALUES (
        ${tenantId}, ${body.name}, ${body.period},
        ${body.periodStart}::date, ${body.periodEnd}::date,
        ${body.currency}, ${body.notes ?? null}
      )
      RETURNING id
    `);

    const run = runResult.rows[0] as { id: string } | undefined;
    if (!run) return c.json({ error: 'Failed to create payroll run' }, 500);

    // Build and insert payroll items
    const items = await buildPayrollItems(tenantId, run.id, body.period, body.periodStart, body.periodEnd, body.currency);
    await insertItemsAndUpdateTotals(tenantId, run.id, items);

    // Return run with items
    const updatedRun = await sharedDb.execute(sql`
      SELECT ${RUN} FROM "payrollRuns" WHERE id = ${run.id} AND "tenantId" = ${tenantId} LIMIT 1
    `);
    const itemsResult = await sharedDb.execute(sql`
      SELECT * FROM "payrollItems" WHERE "runId" = ${run.id} AND "tenantId" = ${tenantId} ORDER BY "employeeName"
    `);

    return c.json({ ...updatedRun.rows[0], items: itemsResult.rows }, 201);
  } catch (err) {
    return handleRouteError(c, err, 'POST /payroll-runs');
  }
});

// ── Get run with items ─────────────────────────────────────────

payrollRunsRouter.get('/:id', async (c) => {
  try {
    const { tenantId } = c.get('tenantCtx');
    const id = c.req.param('id');

    const runResult = await sharedDb.execute(sql`
      SELECT ${RUN} FROM "payrollRuns" WHERE id = ${id} AND "tenantId" = ${tenantId} LIMIT 1
    `);
    if (!runResult.rows[0]) return c.json({ error: 'Not found' }, 404);

    const itemsResult = await sharedDb.execute(sql`
      SELECT * FROM "payrollItems" WHERE "runId" = ${id} AND "tenantId" = ${tenantId} ORDER BY "employeeName"
    `);

    return c.json({ ...runResult.rows[0], items: itemsResult.rows });
  } catch (err) {
    return handleRouteError(c, err, 'GET /payroll-runs/:id');
  }
});

// ── Update run metadata ────────────────────────────────────────

const updateRunSchema = z.object({
  name: z.string().min(1).optional(),
  notes: z.string().optional(),
  currency: z.string().length(3).toUpperCase().optional(),
});

payrollRunsRouter.put('/:id', zValidator('json', updateRunSchema), async (c) => {
  try {
    const { tenantId } = c.get('tenantCtx');
    const id = c.req.param('id');
    const body = c.req.valid('json');

    const check = await sharedDb.execute(sql`
      SELECT id, status FROM "payrollRuns" WHERE id = ${id} AND "tenantId" = ${tenantId} LIMIT 1
    `);
    const existing = check.rows[0] as { id: string; status: string } | undefined;
    if (!existing) return c.json({ error: 'Not found' }, 404);
    if (existing.status === 'paid') return c.json({ error: 'Cannot update a paid payroll run' }, 400);

    const result = await sharedDb.execute(sql`
      UPDATE "payrollRuns"
      SET
        name       = COALESCE(${body.name ?? null}, name),
        notes      = COALESCE(${body.notes ?? null}, notes),
        currency   = COALESCE(${body.currency ?? null}, currency),
        "updatedAt" = now()
      WHERE id = ${id} AND "tenantId" = ${tenantId}
      RETURNING ${RUN}
    `);

    return c.json(result.rows[0]);
  } catch (err) {
    return handleRouteError(c, err, 'PUT /payroll-runs/:id');
  }
});

// ── Delete run ─────────────────────────────────────────────────

payrollRunsRouter.delete('/:id', async (c) => {
  try {
    const { tenantId } = c.get('tenantCtx');
    const id = c.req.param('id');

    const check = await sharedDb.execute(sql`
      SELECT id, status FROM "payrollRuns" WHERE id = ${id} AND "tenantId" = ${tenantId} LIMIT 1
    `);
    const existing = check.rows[0] as { id: string; status: string } | undefined;
    if (!existing) return c.json({ error: 'Not found' }, 404);
    if (existing.status !== 'draft') return c.json({ error: 'Only draft payroll runs can be deleted' }, 400);

    await sharedDb.execute(sql`DELETE FROM "payrollRuns" WHERE id = ${id} AND "tenantId" = ${tenantId}`);

    return c.json({ success: true });
  } catch (err) {
    return handleRouteError(c, err, 'DELETE /payroll-runs/:id');
  }
});

// ── Update status ──────────────────────────────────────────────

const VALID_TRANSITIONS: Record<string, string[]> = {
  draft: ['processing', 'cancelled'],
  processing: ['approved', 'cancelled'],
  approved: ['paid', 'cancelled'],
};

const updateStatusSchema = z.object({
  status: z.enum(['processing', 'approved', 'paid', 'cancelled']),
  approvedBy: z.string().optional(),
});

payrollRunsRouter.put('/:id/status', zValidator('json', updateStatusSchema), async (c) => {
  try {
    const { tenantId, identityId } = c.get('tenantCtx');
    const id = c.req.param('id');
    const { status, approvedBy } = c.req.valid('json');

    const check = await sharedDb.execute(sql`
      SELECT id, status FROM "payrollRuns" WHERE id = ${id} AND "tenantId" = ${tenantId} LIMIT 1
    `);
    const existing = check.rows[0] as { id: string; status: string } | undefined;
    if (!existing) return c.json({ error: 'Not found' }, 404);

    const allowed = VALID_TRANSITIONS[existing.status] ?? [];
    if (!allowed.includes(status)) {
      return c.json({ error: `Cannot transition from '${existing.status}' to '${status}'` }, 400);
    }

    if (status === 'approved' || status === 'paid') {
      const negative = await sharedDb.execute(sql`
        SELECT "employeeName" FROM "payrollItems"
        WHERE "runId" = ${id} AND "tenantId" = ${tenantId} AND "netPay" < 0 LIMIT 1
      `);
      const row = negative.rows[0] as { employeeName: string } | undefined;
      if (row) return c.json({ error: `The deductions for ${row.employeeName} are higher than the gross pay` }, 400);
    }

    const isApproving = status === 'approved';
    const isPaying = status === 'paid';

    const result = await sharedDb.execute(sql`
      UPDATE "payrollRuns"
      SET
        status      = ${status},
        "approvedBy" = CASE WHEN ${isApproving} THEN COALESCE(${approvedBy ?? identityId ?? null}::text, "approvedBy") ELSE "approvedBy" END,
        "approvedAt" = CASE WHEN ${isApproving} AND "approvedAt" IS NULL THEN now() ELSE "approvedAt" END,
        "paidAt"    = CASE WHEN ${isPaying} AND "paidAt" IS NULL THEN now() ELSE "paidAt" END,
        "updatedAt" = now()
      WHERE id = ${id} AND "tenantId" = ${tenantId}
      RETURNING ${RUN}
    `);

    return c.json(result.rows[0]);
  } catch (err) {
    return handleRouteError(c, err, 'PUT /payroll-runs/:id/status');
  }
});

// ── Recalculate ────────────────────────────────────────────────

payrollRunsRouter.post('/:id/recalculate', async (c) => {
  try {
    const { tenantId } = c.get('tenantCtx');
    const id = c.req.param('id');

    const check = await sharedDb.execute(sql`
      SELECT id, status, period, currency, "periodStart"::text AS "periodStart", "periodEnd"::text AS "periodEnd"
      FROM "payrollRuns"
      WHERE id = ${id} AND "tenantId" = ${tenantId}
      LIMIT 1
    `);
    const run = check.rows[0] as {
      id: string;
      status: string;
      period: string;
      currency: string;
      periodStart: string;
      periodEnd: string;
    } | undefined;

    if (!run) return c.json({ error: 'Not found' }, 404);
    if (!['draft', 'processing'].includes(run.status)) {
      return c.json({ error: 'Recalculation only allowed for draft or processing runs' }, 400);
    }

    // Built before the old items go, because it reads the deductions entered on them
    const items = await buildPayrollItems(tenantId, id, run.period, run.periodStart, run.periodEnd, run.currency);
    await sharedDb.execute(sql`
      DELETE FROM "payrollItems" WHERE "runId" = ${id} AND "tenantId" = ${tenantId}
    `);
    await insertItemsAndUpdateTotals(tenantId, id, items);

    const updatedRun = await sharedDb.execute(sql`
      SELECT ${RUN} FROM "payrollRuns" WHERE id = ${id} AND "tenantId" = ${tenantId} LIMIT 1
    `);
    const itemsResult = await sharedDb.execute(sql`
      SELECT * FROM "payrollItems" WHERE "runId" = ${id} AND "tenantId" = ${tenantId} ORDER BY "employeeName"
    `);

    return c.json({ ...updatedRun.rows[0], items: itemsResult.rows });
  } catch (err) {
    return handleRouteError(c, err, 'POST /payroll-runs/:id/recalculate');
  }
});

// ── Items: list and enter deductions ───────────────────────────

payrollRunsRouter.get('/:id/items', async (c) => {
  try {
    const { tenantId } = c.get('tenantCtx');
    const result = await sharedDb.execute(sql`
      SELECT * FROM "payrollItems"
      WHERE "runId" = ${c.req.param('id')} AND "tenantId" = ${tenantId} ORDER BY "employeeName"
    `);
    return c.json(result.rows);
  } catch (err) {
    return handleRouteError(c, err, 'GET /payroll-runs/:id/items');
  }
});

const amount = z.number().min(0).max(99999999);
const deductionsSchema = z.object({
  taxDeduction: amount,
  socialSecurity: amount,
  medicare: amount,
  otherDeductions: amount,
});

payrollRunsRouter.put('/:id/items/:itemId', zValidator('json', deductionsSchema), async (c) => {
  try {
    const { tenantId } = c.get('tenantCtx');
    const { id, itemId } = c.req.param();
    const body = c.req.valid('json');

    const found = await sharedDb.execute(sql`
      SELECT r.status, i."grossPay" FROM "payrollItems" i
      JOIN "payrollRuns" r ON r.id = i."runId" AND r."tenantId" = i."tenantId"
      WHERE i.id = ${itemId} AND i."runId" = ${id} AND i."tenantId" = ${tenantId}
    `);
    const row = found.rows[0] as { status: string; grossPay: string } | undefined;
    if (!row) return c.json({ error: 'Not found' }, 404);
    if (!['draft', 'processing'].includes(row.status)) {
      return c.json({ error: 'Deductions can only be changed before the run is approved' }, 400);
    }

    const total = cents(DEDUCTIONS.reduce((n, k) => n + body[k], 0));
    const net = cents(Number(row.grossPay) - total);
    if (net < 0) return c.json({ error: 'The deductions are higher than the gross pay' }, 400);

    const result = await sharedDb.execute(sql`
      UPDATE "payrollItems"
      SET "taxDeduction" = ${body.taxDeduction}, "socialSecurity" = ${body.socialSecurity},
        medicare = ${body.medicare}, "otherDeductions" = ${body.otherDeductions},
        "totalDeductions" = ${total}, "netPay" = ${net}
      WHERE id = ${itemId} AND "tenantId" = ${tenantId}
      RETURNING *
    `);
    await updateRunTotals(tenantId, id);
    return c.json(result.rows[0]);
  } catch (err) {
    return handleRouteError(c, err, 'PUT /payroll-runs/:id/items/:itemId');
  }
});

// ── Generate payslip HTML ──────────────────────────────────────

payrollRunsRouter.get('/:id/payslip/:itemId', async (c) => {
  try {
    const { tenantId } = c.get('tenantCtx');
    const runId = c.req.param('id');
    const itemId = c.req.param('itemId');

    const runResult = await sharedDb.execute(sql`
      SELECT ${RUN} FROM "payrollRuns" WHERE id = ${runId} AND "tenantId" = ${tenantId} LIMIT 1
    `);
    const run = runResult.rows[0] as {
      name: string;
      period: string;
      periodStart: string;
      periodEnd: string;
      currency: string;
    } | undefined;
    if (!run) return c.json({ error: 'Run not found' }, 404);

    const itemResult = await sharedDb.execute(sql`
      SELECT * FROM "payrollItems"
      WHERE id = ${itemId} AND "runId" = ${runId} AND "tenantId" = ${tenantId}
      LIMIT 1
    `);
    const item = itemResult.rows[0] as {
      employeeName: string;
      employeeEmail: string | null;
      baseSalary: string;
      hoursWorked: string | null;
      grossPay: string;
      taxDeduction: string;
      socialSecurity: string;
      medicare: string;
      otherDeductions: string;
      totalDeductions: string;
      netPay: string;
    } | undefined;
    if (!item) return c.json({ error: 'Payslip item not found' }, 404);

    const fmt = (n: string | number) =>
      Number(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

    const esc = (v: string) => v.replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);
    const periodLabel = `${run.periodStart} to ${run.periodEnd}`;
    const currency = esc(run.currency);
    const company = esc((await companyName(tenantId)) ?? '');

    const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8"/>
<meta name="viewport" content="width=device-width, initial-scale=1.0"/>
<title>Payslip: ${esc(item.employeeName)}</title>
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body { font-family: 'Segoe UI', Arial, sans-serif; font-size: 13px; color: #222; background: #fff; padding: 32px; }
  .header { display: flex; justify-content: space-between; align-items: flex-start; border-bottom: 2px solid #1a56db; padding-bottom: 16px; margin-bottom: 24px; }
  .company { font-size: 22px; font-weight: 700; color: #1a56db; }
  .company-sub { font-size: 11px; color: #6b7280; margin-top: 2px; }
  .payslip-title { font-size: 16px; font-weight: 600; text-align: right; }
  .period { font-size: 11px; color: #6b7280; text-align: right; margin-top: 4px; }
  .employee-section { display: flex; gap: 32px; background: #f9fafb; border-radius: 8px; padding: 16px; margin-bottom: 24px; }
  .employee-section div { flex: 1; }
  .label { font-size: 10px; text-transform: uppercase; color: #6b7280; letter-spacing: 0.05em; margin-bottom: 2px; }
  .value { font-size: 13px; font-weight: 500; }
  table { width: 100%; border-collapse: collapse; margin-bottom: 20px; }
  th { background: #f3f4f6; text-align: left; padding: 8px 12px; font-size: 11px; text-transform: uppercase; color: #6b7280; letter-spacing: 0.05em; }
  td { padding: 9px 12px; border-bottom: 1px solid #f0f0f0; }
  td:last-child { text-align: right; font-weight: 500; }
  .section-title { font-size: 12px; font-weight: 600; color: #374151; margin-bottom: 8px; text-transform: uppercase; letter-spacing: 0.05em; }
  .net-pay-box { background: #1a56db; color: #fff; border-radius: 8px; padding: 16px 20px; display: flex; justify-content: space-between; align-items: center; margin-top: 8px; }
  .net-pay-label { font-size: 14px; font-weight: 600; }
  .net-pay-amount { font-size: 22px; font-weight: 700; }
  .footer { margin-top: 32px; font-size: 10px; color: #9ca3af; border-top: 1px solid #e5e7eb; padding-top: 12px; }
  @media print { body { padding: 16px; } }
</style>
</head>
<body>
<div class="header">
  <div>
    <div class="company">${company}</div>
  </div>
  <div>
    <div class="payslip-title">Pay Slip</div>
    <div class="period">Period: ${periodLabel}</div>
    <div class="period">Run: ${esc(run.name)}</div>
  </div>
</div>

<div class="employee-section">
  <div>
    <div class="label">Employee Name</div>
    <div class="value">${esc(item.employeeName)}</div>
  </div>
  <div>
    <div class="label">Email</div>
    <div class="value">${esc(item.employeeEmail ?? '')}</div>
  </div>
  <div>
    <div class="label">Pay Period</div>
    <div class="value">${periodLabel}</div>
  </div>
  <div>
    <div class="label">Currency</div>
    <div class="value">${currency}</div>
  </div>
</div>

<div class="section-title">Earnings</div>
<table>
  <thead><tr><th>Description</th><th style="text-align:right">Amount (${currency})</th></tr></thead>
  <tbody>
    <tr><td>${item.hoursWorked == null ? 'Yearly salary' : 'Rate per hour'}</td><td>${fmt(item.baseSalary)}</td></tr>
    ${item.hoursWorked ? `<tr><td>Hours Worked</td><td>${fmt(item.hoursWorked)} hrs</td></tr>` : ''}
    <tr><td><strong>Gross Pay</strong></td><td><strong>${fmt(item.grossPay)}</strong></td></tr>
  </tbody>
</table>

<div class="section-title">Deductions</div>
<table>
  <thead><tr><th>Description</th><th style="text-align:right">Amount (${currency})</th></tr></thead>
  <tbody>
    <tr><td>Tax</td><td>${fmt(item.taxDeduction)}</td></tr>
    <tr><td>Social security</td><td>${fmt(item.socialSecurity)}</td></tr>
    <tr><td>Medicare</td><td>${fmt(item.medicare)}</td></tr>
    ${Number(item.otherDeductions) > 0 ? `<tr><td>Other Deductions</td><td>${fmt(item.otherDeductions)}</td></tr>` : ''}
    <tr><td><strong>Total Deductions</strong></td><td><strong>${fmt(item.totalDeductions)}</strong></td></tr>
  </tbody>
</table>

<div class="net-pay-box">
  <div class="net-pay-label">Net Pay</div>
  <div class="net-pay-amount">${currency} ${fmt(item.netPay)}</div>
</div>

<div class="footer">
  Please keep this payslip for your records.
</div>
</body>
</html>`;

    // Mark payslip as generated
    await sharedDb.execute(sql`
      UPDATE "payrollItems" SET "payslipGenerated" = true WHERE id = ${itemId} AND "tenantId" = ${tenantId}
    `);

    return c.json({ html, employeeName: item.employeeName, period: periodLabel });
  } catch (err) {
    return handleRouteError(c, err, 'GET /payroll-runs/:id/payslip/:itemId');
  }
});
