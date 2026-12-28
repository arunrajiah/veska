import { Hono } from 'hono';
import { sql } from 'drizzle-orm';
import { sharedDb as db } from '../shared.js';
import type { AnomalyRecord } from '@veska/core';
import type { TenantContext } from '../middleware/tenant-context.js';
import type { SessionContext } from '../middleware/session.js';
import { userCan } from '../lib/permissions.js';
import { inventoryTotals } from './inventory.js';
import { OPEN, OVERDUE, OWED, TOTAL, invoicePayments, usdConverter } from '../lib/invoice-sql.js';

export const dashboardRouter = new Hono<{ Variables: TenantContext & SessionContext }>();

// ── Types ─────────────────────────────────────────────────────

interface ActivityItem {
  id: string;
  entityType: string;
  label: string;
  verb: string;
  status: string | undefined;
  createdAt: unknown;
}

// ── Helpers ───────────────────────────────────────────────────

// Keys are entity types as stored in "entityRecords" (PascalCase). They used to be
// snake_case here, so every lookup missed and the feed showed a generic verb.
function getVerb(entityType: string, status?: string): string {
  const map: Record<string, string> = {
    Invoice: status === 'paid' ? 'Invoice paid' : 'Invoice updated',
    Expense: status && status !== 'draft' ? `Expense ${status}` : 'Expense updated',
    Employee: 'Employee record updated',
    SalesOrder: status === 'delivered' ? 'Order delivered' : 'Order updated',
    PurchaseOrder: status === 'approved' ? 'PO approved' : 'PO updated',
    Project: 'Project updated',
    Deal: status === 'won' ? 'Deal won' : 'Deal updated',
    PayrollRun: status === 'completed' ? 'Payroll completed' : 'Payroll updated',
    TimeEntry: 'Time logged',
    Product: 'Product updated',
    StockMovement: 'Stock moved',
    LeaveRequest: status === 'approved' ? 'Leave approved' : 'Leave request updated',
    Task: 'Task updated',
    Warehouse: 'Warehouse updated',
    GoodsReceivedNote: 'Goods received',
    Department: 'Department updated',
    Contact: 'Contact updated',
    Ticket: status === 'resolved' ? 'Ticket resolved' : 'Ticket updated',
  };
  return map[entityType] ?? 'Record updated';
}

function toActivity(record: Record<string, unknown>): ActivityItem {
  const d = (record['data'] as Record<string, unknown>) ?? {};
  // Covers the field each entity type actually uses for its human name. Types whose
  // label lives elsewhere (TimeEntry.description, PayrollRun.period, orders'
  // orderNumber) previously fell through to a raw id fragment, so the activity feed
  // showed rows like "Time logged  c9d381f5".
  const label =
    (d['title'] as string) ||
    (d['name'] as string) ||
    (d['orderNumber'] as string) ||
    (d['number'] as string) ||
    (d['subject'] as string) ||
    (d['description'] as string) ||
    (d['period'] as string) ||
    (record['id'] as string).slice(0, 8);
  const entityType = (record['entity_type'] ?? record['entityType']) as string;
  const status = (d['status'] as string | undefined) ?? (record['status'] as string | undefined);
  const verb = getVerb(entityType, status);
  return {
    id: record['id'] as string,
    entityType,
    label,
    verb,
    status,
    // The Admin UI reads `createdAt`; this used to be emitted as `timestamp`, so the
    // feed rendered "NaNd ago" for every row.
    createdAt: record['updatedAt'] ?? record['createdAt'],
  };
}

// ── GET /stats ────────────────────────────────────────────────

// drizzle-orm/postgres-js returns rows as a plain array from db.execute(),
// not as { rows: [...] }. This helper normalises the result.
function firstRow(result: unknown): Record<string, string> | undefined {
  if (Array.isArray(result)) return result[0] as Record<string, string> | undefined;
  const r = result as { rows?: unknown[] };
  return r.rows?.[0] as Record<string, string> | undefined;
}

function allRows(result: unknown): Record<string, unknown>[] {
  if (Array.isArray(result)) return result as Record<string, unknown>[];
  const r = result as { rows?: unknown[] };
  return (r.rows ?? []) as Record<string, unknown>[];
}

dashboardRouter.get('/stats', async (c) => {
  const { tenantId } = c.get('tenantCtx');

  const usd = await usdConverter();
  const payments = await invoicePayments(tenantId);

  const [
    financeResult,
    hrEmployeesResult,
    hrLeaveResult,
    hrPayrollResult,
    inventoryResult,
    salesOrdersResult,
    dealsResult,
    projectsResult,
    tasksResult,
    purchaseOrdersResult,
    approvalsResult,
    timeResult,
  ] = await Promise.all([
    // Finance: invoices + expenses combined
    (async () => {
      const res = await db.execute(sql`
        SELECT
          COALESCE(SUM(${usd(OWED)}) FILTER (WHERE "entityType" = 'Invoice' AND ${OPEN}), 0) AS outstanding,
          (SELECT COALESCE(SUM(amount), 0) FROM ${payments} paid WHERE day >= date_trunc('month', now())::date) AS paid_this_month,
          COALESCE(SUM(${usd(TOTAL)}) FILTER (WHERE "entityType" = 'Expense' AND data->>'status' IN ('submitted', 'approved')), 0) AS expenses_pending,
          COUNT(*) FILTER (WHERE "entityType" = 'Invoice' AND ${OVERDUE}) AS overdue_count
        FROM "entityRecords"
        WHERE "tenantId" = ${tenantId}
          AND "entityType" IN ('Invoice', 'Expense')
          AND "deletedAt" IS NULL
      `);
      return firstRow(res);
    })(),

    // HR: active employees
    (async () => {
      const res = await db.execute(sql`
        SELECT COUNT(*) AS count
        FROM "entityRecords"
        WHERE "tenantId" = ${tenantId}
          AND "entityType" = 'Employee'
          AND "deletedAt" IS NULL
          AND data->>'status' = 'active'
      `);
      return firstRow(res);
    })(),

    // HR: pending leave requests
    (async () => {
      const res = await db.execute(sql`
        SELECT COUNT(*) AS count
        FROM "entityRecords"
        WHERE "tenantId" = ${tenantId}
          AND "entityType" = 'LeaveRequest'
          AND "deletedAt" IS NULL
          AND data->>'status' = 'pending'
      `);
      return firstRow(res);
    })(),

    // HR: payroll runs this month
    (async () => {
      const res = await db.execute(sql`
        SELECT COUNT(*) AS count
        FROM "payrollRuns"
        WHERE "tenantId" = ${tenantId}
          AND "createdAt" >= date_trunc('month', now())
          AND "createdAt" <= now()
      `);
      return firstRow(res);
    })(),

    // Inventory
    inventoryTotals(db, tenantId),

    // Sales orders
    (async () => {
      const res = await db.execute(sql`
        SELECT COUNT(*) AS count
        FROM "entityRecords"
        WHERE "tenantId" = ${tenantId}
          AND "entityType" = 'SalesOrder'
          AND "deletedAt" IS NULL
          AND data->>'status' NOT IN ('delivered', 'cancelled')
      `);
      return firstRow(res);
    })(),

    // Deals
    (async () => {
      const res = await db.execute(sql`
        SELECT
          COUNT(*) AS count,
          COALESCE(SUM(${usd(sql`value`)}), 0) AS total_value
        FROM (SELECT *, jsonb_build_object('currency', currency) AS data FROM "crmDeals") deals
        WHERE "tenantId" = ${tenantId}
          AND status = 'open'
      `);
      return firstRow(res);
    })(),

    // Projects
    (async () => {
      const res = await db.execute(sql`
        SELECT COUNT(*) AS count
        FROM "entityRecords"
        WHERE "tenantId" = ${tenantId}
          AND "entityType" = 'Project'
          AND "deletedAt" IS NULL
          AND data->>'status' IN ('active', 'in_progress')
      `);
      return firstRow(res);
    })(),

    // Tasks in progress
    (async () => {
      const res = await db.execute(sql`
        SELECT COUNT(*) AS count
        FROM "entityRecords"
        WHERE "tenantId" = ${tenantId}
          AND "entityType" = 'Task'
          AND "deletedAt" IS NULL
          AND data->>'status' = 'in_progress'
      `);
      return firstRow(res);
    })(),

    // Purchase orders
    (async () => {
      const res = await db.execute(sql`
        SELECT COUNT(*) AS count
        FROM "entityRecords"
        WHERE "tenantId" = ${tenantId}
          AND "entityType" = 'PurchaseOrder'
          AND "deletedAt" IS NULL
          AND data->>'status' NOT IN ('received', 'cancelled')
      `);
      return firstRow(res);
    })(),

    // Pending approvals
    (async () => {
      const res = await db.execute(sql`
        SELECT
          (SELECT COUNT(*) FROM "approvalRequests" WHERE "tenantId"::text = ${tenantId} AND "status" = 'pending')
          + (SELECT COUNT(*) FROM "approvalTriggers" WHERE "tenantId"::text = ${tenantId} AND "status" = 'pending') AS count
      `);
      return firstRow(res);
    })(),

    // Time entries this week
    (async () => {
      const res = await db.execute(sql`
        SELECT COALESCE(SUM((data->>'hours')::numeric), 0) AS total_hours
        FROM "entityRecords"
        WHERE "tenantId" = ${tenantId}
          AND "entityType" = 'TimeEntry'
          AND "deletedAt" IS NULL
          AND "veskaDay"(data->>'date', "createdAt"::text) BETWEEN date_trunc('week', now())::date AND current_date
      `);
      return firstRow(res);
    })(),
  ]);

  const n = (v: string | undefined) => Number(v ?? 0);

  return c.json({
    finance: {
      totalOutstandingInvoices: n(financeResult?.['outstanding']),
      totalPaidThisMonth: n(financeResult?.['paid_this_month']),
      totalExpensesPending: n(financeResult?.['expenses_pending']),
      overdueInvoicesCount: n(financeResult?.['overdue_count']),
    },
    hr: {
      activeEmployees: n(hrEmployeesResult?.['count']),
      pendingLeaveRequests: n(hrLeaveResult?.['count']),
      payrollRunsThisMonth: n(hrPayrollResult?.['count']),
    },
    inventory: inventoryResult,
    sales: {
      openOrdersCount: n(salesOrdersResult?.['count']),
      openDealsCount: n(dealsResult?.['count']),
      openDealsValue: n(dealsResult?.['total_value']),
    },
    projects: {
      activeProjects: n(projectsResult?.['count']),
      tasksInProgress: n(tasksResult?.['count']),
    },
    purchasing: {
      openPOsCount: n(purchaseOrdersResult?.['count']),
      pendingApprovals: n(approvalsResult?.['count']),
    },
    time: {
      hoursLoggedThisWeek: n(timeResult?.['total_hours']),
    },
  });
});

// ── GET /activity ─────────────────────────────────────────────

dashboardRouter.get('/activity', async (c) => {
  const { tenantId } = c.get('tenantCtx');
  const rawLimit = parseInt(c.req.query('limit') ?? '20', 10);
  const limit = Math.min(isNaN(rawLimit) ? 20 : rawLimit, 50);

  try {
    const result = await db.execute(sql`
      SELECT
        id,
        "entityType",
        data->>'status' AS status,
        data->>'title' AS title,
        data->>'name' AS name,
        data->>'number' AS number,
        data->>'subject' AS subject,
        data->>'description' AS description,
        data->>'period' AS period,
        data->>'orderNumber' AS "orderNumber",
        data,
        "createdAt",
        "updatedAt"
      FROM "entityRecords"
      WHERE "tenantId" = ${tenantId}
        AND "deletedAt" IS NULL
        AND "entityType" NOT IN ('Notification', 'TenantConfig', 'AIAlert')
      ORDER BY "updatedAt" DESC
      LIMIT ${limit}
    `);

    const activities: ActivityItem[] = allRows(result).map((row) => {
      // Merge top-level fields into a data-like shape for toActivity
      const enriched: Record<string, unknown> = {
        ...row,
        data: {
          status: row['status'],
          title: row['title'],
          name: row['name'],
          number: row['number'],
          subject: row['subject'],
          ...(typeof row['data'] === 'object' && row['data'] !== null
            ? (row['data'] as Record<string, unknown>)
            : {}),
        },
      };
      return toActivity(enriched);
    });

    return c.json({ activities, generatedAt: new Date().toISOString() });
  } catch (err) {
    console.error('[dashboard/activity]', err);
    return c.json({ error: 'Could not load recent activity' }, 500);
  }
});

// ── GET /alerts ───────────────────────────────────────────────

/**
 * What the last anomaly scan found (see workers/anomaly-worker.ts). A scan runs every 6 hours and
 * stores nothing when all is well, so an older alert has been settled and is not shown.
 */
dashboardRouter.get('/alerts', async (c) => {
  const { tenantId } = c.get('tenantCtx');
  try {
    const row = allRows(await db.execute(sql`
      SELECT data, "createdAt"
      FROM "entityRecords"
      WHERE "tenantId" = ${tenantId}
        AND "entityType" = 'AIAlert'
        AND "deletedAt" IS NULL
        AND "createdAt" > now() - INTERVAL '7 hours'
      ORDER BY "createdAt" DESC
      LIMIT 1
    `))[0];
    if (!row) return c.json({ summary: null, items: [], generatedAt: null });

    const data = row['data'] as { summary?: string | null; anomalies?: AnomalyRecord[] };
    // Budgets, invoices and contracts need invoices:read on their own pages, and the summary mentions them.
    const seesFinance = await userCan(tenantId, c.get('userId'), 'invoices:read');
    const items = (data.anomalies ?? []).filter((a) => seesFinance || a.type === 'sla_breach');
    return c.json({
      summary: seesFinance ? (data.summary ?? null) : null,
      items: items.map((a) => ({
        type: a.type,
        description: a.description,
        // A budget alert is about one line; the page to open is its budget.
        targetId: a.type === 'budget_overrun' ? (a.metadata?.['budgetId'] ?? null) : (a.entityId ?? null),
      })),
      generatedAt: new Date(String(row['createdAt'])).toISOString(),
    });
  } catch (err) {
    console.error('[dashboard/alerts]', err);
    return c.json({ error: 'Could not load alerts' }, 500);
  }
});

// ── GET /quick-stats ──────────────────────────────────────────

dashboardRouter.get('/quick-stats', async (c) => {
  const { tenantId } = c.get('tenantCtx');

  const usd = await usdConverter();
  const [invoicesResult, employeesResult, ordersResult, approvalsResult] = await Promise.all([
    (async () => {
      const res = await db.execute(sql`
        SELECT COALESCE(SUM(${usd(OWED)}), 0) AS outstanding
        FROM "entityRecords"
        WHERE "tenantId" = ${tenantId}
          AND "entityType" = 'Invoice'
          AND ${OPEN}
          AND "deletedAt" IS NULL
      `);
      return firstRow(res);
    })(),

    (async () => {
      const res = await db.execute(sql`
        SELECT COUNT(*) AS count
        FROM "entityRecords"
        WHERE "tenantId" = ${tenantId}
          AND "entityType" = 'Employee'
          AND "deletedAt" IS NULL
          AND data->>'status' = 'active'
      `);
      return firstRow(res);
    })(),

    (async () => {
      const res = await db.execute(sql`
        SELECT COUNT(*) AS count
        FROM "entityRecords"
        WHERE "tenantId" = ${tenantId}
          AND "entityType" = 'SalesOrder'
          AND "deletedAt" IS NULL
          AND data->>'status' NOT IN ('delivered', 'cancelled')
      `);
      return firstRow(res);
    })(),

    (async () => {
      const res = await db.execute(sql`
        SELECT
          (SELECT COUNT(*) FROM "approvalRequests" WHERE "tenantId"::text = ${tenantId} AND "status" = 'pending')
          + (SELECT COUNT(*) FROM "approvalTriggers" WHERE "tenantId"::text = ${tenantId} AND "status" = 'pending') AS count
      `);
      return firstRow(res);
    })(),
  ]);

  const n = (v: string | undefined) => Number(v ?? 0);

  return c.json({
    outstandingInvoices: n(invoicesResult?.['outstanding']),
    activeEmployees: n(employeesResult?.['count']),
    openOrders: n(ordersResult?.['count']),
    pendingApprovals: n(approvalsResult?.['count']),
  });
});
