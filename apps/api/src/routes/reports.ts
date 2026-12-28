import { Hono } from 'hono';
import { eq, and, isNull, sql } from 'drizzle-orm';
import { schema } from '@veska/core';
import { aiLimit } from '../lib/rate-limiters.js';
import type { TenantContext } from '../middleware/tenant-context.js';
import { sharedLlm } from '../shared.js';
import { DAY, ISSUED, OPEN, OVERDUE, OWED, TOTAL } from '../lib/invoice-sql.js';
import { productsWithStock } from './inventory.js';

// ── Saved-report types ────────────────────────────────────────

interface MetricConfig {
  field: string;
  aggregation: 'sum' | 'avg' | 'count' | 'min' | 'max';
  label: string;
}

interface FilterConfig {
  field: string;
  operator: BuilderFilter['operator'];
  value: string | number;
}

interface DateRangeConfig {
  field: string;
  from?: string;
  to?: string;
}

interface ReportConfig {
  entityType: string;
  metrics: MetricConfig[];
  filters: FilterConfig[];
  groupBy?: string;
  dateRange?: DateRangeConfig;
}

// Sanitise a JSONB field path so it only contains safe characters.
function safePgField(field: string): string {
  return field.replace(/[^a-zA-Z0-9_.]/g, '');
}

const AGGREGATIONS = new Set(['count', 'sum', 'avg', 'min', 'max']);

/** The text of a field. Older records use camelCase keys, so due_date also finds dueDate. */
function textOf(field: string): string {
  const name = safePgField(field);
  const camel = name.replace(/_([a-z])/g, (_, ch: string) => ch.toUpperCase());
  return camel === name ? `data->>'${name}'` : `COALESCE(data->>'${name}', data->>'${camel}')`;
}

/** The number in a field, or null when it holds something else, so one odd record cannot break the report. */
function numberOf(field: string): string {
  const text = textOf(field);
  return `(CASE WHEN ${text} ~ '^-?[0-9]+([.][0-9]+)?$' THEN (${text})::numeric END)`;
}

function aggregate(aggregation: string, field: string): string {
  const agg = AGGREGATIONS.has(aggregation) ? aggregation : 'count';
  return agg === 'count' ? 'COUNT(*)' : `${agg.toUpperCase()}(${numberOf(field)})`;
}

function buildAggregation(metric: MetricConfig): string {
  const label =
    (metric.label ?? '').replace(/[^\w .-]/g, '').trim().slice(0, 60) ||
    safePgField(`${metric.aggregation}_${metric.field || 'records'}`);
  return `${aggregate(metric.aggregation, metric.field)} AS "${label}"`;
}

/** The records a report reads, as (id, data, createdAt). Contacts and deals have tables of their own. */
function sourceOf(tenantId: string, entityType: string) {
  if (entityType === 'Contact') {
    return sql`(SELECT t.id, to_jsonb(t) AS data, t."createdAt" FROM "crmContacts" t WHERE t."tenantId" = ${tenantId}) src`;
  }
  if (entityType === 'Deal') {
    return sql`(
      SELECT t.id, to_jsonb(t) || jsonb_build_object('stage', st.name, 'contact', ct.name) AS data, t."createdAt"
      FROM "crmDeals" t
      LEFT JOIN "dealStages" st ON st.id = t."stageId" AND st."tenantId" = t."tenantId"
      LEFT JOIN "crmContacts" ct ON ct.id = t."contactId" AND ct."tenantId" = t."tenantId"
      WHERE t."tenantId" = ${tenantId}
    ) src`;
  }
  return sql`(
    SELECT id, jsonb_build_object('createdAt', "createdAt", 'updatedAt', "updatedAt") || data AS data, "createdAt"
    FROM "entityRecords"
    WHERE "tenantId" = ${tenantId} AND lower("entityType") = ${entityType.toLowerCase()} AND "deletedAt" IS NULL
  ) src`;
}

function whereOf(filters: BuilderFilter[] = [], dateRange?: DateRangeConfig) {
  const conditions: ReturnType<typeof sql>[] = [sql`true`];
  if (dateRange?.field) {
    const day = sql.raw(`"veskaDay"(${textOf(dateRange.field)})`);
    if (dateRange.from) conditions.push(sql`${day} >= ${dateRange.from}::date`);
    if (dateRange.to) conditions.push(sql`${day} <= ${dateRange.to}::date`);
  }
  for (const { field, operator, value } of filters) {
    if (!field) continue;
    const text = sql.raw(textOf(field));
    // Numbers compare as numbers; anything else, such as a date like 2026-01-31, compares as text.
    const numeric = String(value).trim() !== '' && Number.isFinite(Number(value));
    const left = numeric ? sql.raw(numberOf(field)) : text;
    const right = numeric ? sql`${String(value).trim()}::numeric` : sql`${String(value)}`;
    if (operator === 'eq') conditions.push(sql`${text} = ${String(value)}`);
    else if (operator === 'neq') conditions.push(sql`${text} IS DISTINCT FROM ${String(value)}`);
    else if (operator === 'gt') conditions.push(sql`${left} > ${right}`);
    else if (operator === 'lt') conditions.push(sql`${left} < ${right}`);
    else if (operator === 'gte') conditions.push(sql`${left} >= ${right}`);
    else if (operator === 'lte') conditions.push(sql`${left} <= ${right}`);
    else if (operator === 'contains') conditions.push(sql`${text} ILIKE ${'%' + String(value) + '%'}`);
    else if (operator === 'in') {
      const values = (Array.isArray(value) ? value : String(value).split(',')).map((v) => String(v).trim());
      conditions.push(sql`${text} IN (${sql.join(values.map((v) => sql`${v}`), sql`, `)})`);
    }
  }
  return sql.join(conditions, sql` AND `);
}

/** Runs what the report builder describes: a list of fields, or one figure per group. */
async function runDefinition(db: TenantContext['tenantCtx']['db'], tenantId: string, def: ReportDefinition) {
  const from = sql`FROM ${sourceOf(tenantId, def.entityType)} WHERE ${whereOf(def.filters)}`;
  const wanted = Number(def.limit ?? 100);
  const limit = Number.isFinite(wanted) ? Math.min(Math.max(Math.trunc(wanted), 1), 1000) : 1000;
  const dir = def.orderDir === 'desc' ? 'DESC' : 'ASC';
  const fields = (def.fields ?? []).map(safePgField).filter(Boolean);

  let query;
  if (def.groupBy) {
    const group = textOf(def.groupBy);
    const agg = aggregate(def.aggregation ?? 'count', def.aggregationField || fields[0] || 'value');
    const order = def.orderBy && safePgField(def.orderBy) === safePgField(def.groupBy) ? 'group_key' : 'agg_value';
    query = sql`SELECT ${sql.raw(`${group} AS group_key, ${agg} AS agg_value`)} ${from} GROUP BY 1 ORDER BY ${sql.raw(`${order} ${dir} NULLS LAST`)} LIMIT ${limit}`;
  } else {
    const columns = fields.length > 0 ? `id, ${fields.map((f) => `${textOf(f)} AS "${f}"`).join(', ')}` : 'id, data, "createdAt"';
    const order = def.orderBy
      ? `${numberOf(def.orderBy)} ${dir} NULLS LAST, ${textOf(def.orderBy)} ${dir} NULLS LAST`
      : '"createdAt" DESC';
    query = sql`SELECT ${sql.raw(columns)} ${from} ORDER BY ${sql.raw(order)} LIMIT ${limit}`;
  }
  return (await db.execute(query)).rows as Record<string, unknown>[];
}

/** Runs a saved report, whichever of the two screens it was made in. */
async function runSaved(db: TenantContext['tenantCtx']['db'], tenantId: string, config: ReportConfig) {
  const def = config as unknown as ReportDefinition;
  if (Array.isArray(def.fields)) return runDefinition(db, tenantId, def);

  const where = whereOf(config.filters, config.dateRange);
  const parts = (config.metrics ?? []).map(buildAggregation);
  const metrics = sql.raw(parts.length > 0 ? parts.join(', ') : 'COUNT(*) AS count');
  const from = sql`FROM ${sourceOf(tenantId, config.entityType)} WHERE ${where}`;
  const query = config.groupBy
    ? sql`SELECT ${sql.raw(`${textOf(config.groupBy)} AS group_key`)}, ${metrics} ${from} GROUP BY 1 ORDER BY 1`
    : sql`SELECT ${metrics} ${from}`;
  return (await db.execute(query)).rows as Record<string, unknown>[];
}

// ── Builder ReportDefinition types ───────────────────────────

interface BuilderFilter {
  field: string;
  operator: 'eq' | 'neq' | 'gt' | 'lt' | 'gte' | 'lte' | 'contains' | 'in';
  value: string | number | string[];
}

interface ReportDefinition {
  entityType: string;
  fields: string[];
  filters: BuilderFilter[];
  groupBy?: string;
  aggregation?: 'count' | 'sum' | 'avg' | 'min' | 'max';
  aggregationField?: string;
  orderBy?: string;
  orderDir?: 'asc' | 'desc';
  limit?: number;
}

export const reportsRouter = new Hono<{ Variables: TenantContext }>();

// ── POST /reports/run ─────────────────────────────────────────
// Execute a dynamic report definition without saving it first.

reportsRouter.post('/run', async (c) => {
  const { db, tenantId } = c.get('tenantCtx');
  const t0 = Date.now();

  let def: ReportDefinition;
  try {
    def = await c.req.json<ReportDefinition>();
  } catch {
    return c.json({ error: 'Invalid JSON body' }, 400);
  }

  if (!def.entityType) {
    return c.json({ error: 'entityType is required' }, 400);
  }

  try {
    const queryResult = await runDefinition(db, tenantId, def);

    const columns = queryResult.length > 0 ? Object.keys(queryResult[0]!) : [];
    const rows = queryResult.map((r) => columns.map((col) => r[col] ?? null));

    return c.json({
      columns,
      rows,
      total: rows.length,
      executionMs: Date.now() - t0,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return c.json({ error: message }, 500);
  }
});

// ── Finance summary ───────────────────────────────────────────

reportsRouter.get('/finance', async (c) => {
  const { db, tenantId } = c.get('tenantCtx');

  const invoices = sql`"entityRecords" WHERE "tenantId" = ${tenantId} AND "entityType" = 'Invoice' AND "deletedAt" IS NULL
    AND data->>'vendorId' IS NULL AND data->>'supplierId' IS NULL`;
  const currencyOf = sql`upper(COALESCE(data->>'currency', 'USD'))`;

  // Amounts in different currencies cannot be added up, so the report covers one: the one asked for, or the most used.
  const used = await db.execute(sql`SELECT ${currencyOf} AS currency FROM ${invoices} GROUP BY 1 ORDER BY COUNT(*) DESC, 1`);
  const currencies = used.rows.map((r) => String(r['currency']));
  const currency = c.req.query('currency')?.toUpperCase() ?? currencies[0] ?? 'USD';

  // Drafts and voided invoices are not money anyone owes.
  const issued = sql`${invoices} AND ${currencyOf} = ${currency} AND ${ISSUED}`;
  const totals = (
    await db.execute(sql`
      SELECT COALESCE(SUM(${TOTAL}), 0) AS invoiced,
             COALESCE(SUM(${OWED}) FILTER (WHERE ${OPEN}), 0) AS outstanding,
             COUNT(*) FILTER (WHERE ${OVERDUE}) AS overdue
      FROM ${issued}
    `)
  ).rows[0]!;
  const months = await db.execute(sql`
    SELECT to_char(m, 'YYYY-MM') AS month, COALESCE(i.invoiced, 0) AS invoiced, COALESCE(i.owed, 0) AS owed
    FROM generate_series(date_trunc('month', current_date) - interval '5 months', date_trunc('month', current_date), interval '1 month') m
    LEFT JOIN (
      SELECT to_char(${DAY}, 'YYYY-MM') AS month, SUM(${TOTAL}) AS invoiced, SUM(${OWED}) FILTER (WHERE ${OPEN}) AS owed
      FROM ${issued} GROUP BY 1
    ) i ON i.month = to_char(m, 'YYYY-MM')
    ORDER BY 1
  `);
  const cents = (n: number) => Math.round(n * 100) / 100;

  return c.json({
    currency,
    currencies,
    totalInvoiced: Number(totals['invoiced']),
    totalPaid: cents(Number(totals['invoiced']) - Number(totals['outstanding'])),
    totalOutstanding: Number(totals['outstanding']),
    overdueCount: Number(totals['overdue']),
    byMonth: months.rows.map((r) => ({
      month: String(r['month']),
      invoiced: Number(r['invoiced']),
      paid: cents(Number(r['invoiced']) - Number(r['owed'])),
    })),
  });
});

// ── Inventory valuation ───────────────────────────────────────

reportsRouter.get('/inventory', async (c) => {
  const { db, tenantId } = c.get('tenantCtx');

  const products = await productsWithStock(db, tenantId);

  const skuSet = new Set<string>();
  let valuationByCost = 0;

  const items = products.map((p) => {
    const d = p.data as Record<string, unknown>;
    const sku = (d['sku'] as string) ?? '';
    if (sku) skuSet.add(sku);
    const costPrice =
      typeof d['cost_price'] === 'number'
        ? d['cost_price']
        : parseFloat(String(d['cost_price'] ?? '0'));
    const cp = isNaN(costPrice) ? 0 : costPrice;
    const totalQuantity = p.stock;
    const totalValue = totalQuantity * cp;
    valuationByCost += totalValue;
    return {
      productId: p.id,
      productName: (d['name'] as string) ?? '',
      sku,
      totalQuantity,
      costPrice: cp,
      totalValue,
    };
  });

  // Sort by total value descending
  items.sort((a, b) => b.totalValue - a.totalValue);

  return c.json({
    totalProducts: products.length,
    totalSkus: skuSet.size,
    valuationByCost,
    items,
  });
});

// ── HR headcount ──────────────────────────────────────────────

reportsRouter.get('/hr', async (c) => {
  const { db, tenantId } = c.get('tenantCtx');

  const [employees, leaveRequests] = await Promise.all([
    db.query.entityRecords.findMany({
      where: and(
        eq(schema.entityRecords.tenantId, tenantId),
        eq(schema.entityRecords.entityType, 'Employee'),
        isNull(schema.entityRecords.deletedAt),
      ),
    }),
    db.query.entityRecords.findMany({
      where: and(
        eq(schema.entityRecords.tenantId, tenantId),
        eq(schema.entityRecords.entityType, 'LeaveRequest'),
        isNull(schema.entityRecords.deletedAt),
      ),
    }),
  ]);

  const thirtyDaysAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();

  let activeCount = 0;
  let onLeaveCount = 0;
  let inactiveCount = 0;
  const deptMap: Record<string, number> = {};
  const recentHires: unknown[] = [];

  for (const emp of employees) {
    const d = emp.data as Record<string, unknown>;
    const status = (d['status'] as string) ?? 'active';
    if (status === 'active') activeCount++;
    else if (status === 'on_leave') onLeaveCount++;
    else inactiveCount++;

    const dept = (d['department'] as string) ?? 'Unassigned';
    deptMap[dept] = (deptMap[dept] ?? 0) + 1;

    const createdAt =
      typeof emp.createdAt === 'string' ? emp.createdAt : new Date(emp.createdAt).toISOString();
    if (createdAt >= thirtyDaysAgo) recentHires.push(emp);
  }

  const byDepartment = Object.entries(deptMap).map(([department, count]) => ({
    department,
    count,
  }));

  // Leave stats
  let leavePending = 0;
  let leaveApproved = 0;
  let leaveRejected = 0;
  const leaveTypeMap: Record<string, number> = {};

  for (const lr of leaveRequests) {
    const d = lr.data as Record<string, unknown>;
    const st = (d['status'] as string) ?? 'pending';
    if (st === 'pending') leavePending++;
    else if (st === 'approved') leaveApproved++;
    else if (st === 'rejected') leaveRejected++;

    const type = (d['leave_type'] as string) ?? 'other';
    leaveTypeMap[type] = (leaveTypeMap[type] ?? 0) + 1;
  }

  const byType = Object.entries(leaveTypeMap).map(([type, count]) => ({ type, count }));

  return c.json({
    totalEmployees: employees.length,
    activeCount,
    onLeaveCount,
    inactiveCount,
    byDepartment,
    recentHires,
    leaveStats: {
      pending: leavePending,
      approved: leaveApproved,
      rejected: leaveRejected,
      byType,
    },
  });
});

// ── Projects status ───────────────────────────────────────────

reportsRouter.get('/projects', async (c) => {
  const { db, tenantId } = c.get('tenantCtx');

  const [projects, tasks] = await Promise.all([
    db.query.entityRecords.findMany({
      where: and(
        eq(schema.entityRecords.tenantId, tenantId),
        eq(schema.entityRecords.entityType, 'Project'),
        isNull(schema.entityRecords.deletedAt),
      ),
    }),
    db.query.entityRecords.findMany({
      where: and(
        eq(schema.entityRecords.tenantId, tenantId),
        eq(schema.entityRecords.entityType, 'Task'),
        isNull(schema.entityRecords.deletedAt),
      ),
    }),
  ]);

  const today = new Date().toISOString().slice(0, 10);

  // Project counts by status
  const byStatus: Record<string, number> = {
    planning: 0,
    active: 0,
    on_hold: 0,
    completed: 0,
    cancelled: 0,
  };
  for (const p of projects) {
    const d = p.data as Record<string, unknown>;
    const status = (d['status'] as string) ?? 'planning';
    if (status in byStatus) byStatus[status]!++;
  }

  // Task stats
  let taskTodo = 0;
  let taskInProgress = 0;
  let taskReview = 0;
  let taskDone = 0;
  let overdueTaskCount = 0;

  // Tasks per project
  const tasksByProject: Record<string, { total: number; done: number }> = {};

  for (const task of tasks) {
    const d = task.data as Record<string, unknown>;
    const status = (d['status'] as string) ?? 'todo';
    const dueDate = ((d['due_date'] ?? d['dueDate']) as string) ?? '';
    const projectId = ((d['project_id'] ?? d['projectId']) as string) ?? '';

    if (status === 'todo') taskTodo++;
    else if (status === 'in_progress') taskInProgress++;
    else if (status === 'review') taskReview++;
    else if (status === 'done') taskDone++;

    if (dueDate && dueDate < today && status !== 'done') overdueTaskCount++;

    if (projectId) {
      if (!tasksByProject[projectId]) tasksByProject[projectId] = { total: 0, done: 0 };
      tasksByProject[projectId]!.total++;
      if (status === 'done') tasksByProject[projectId]!.done++;
    }
  }

  const totalTasks = tasks.length;
  const completionRate = totalTasks > 0 ? (taskDone / totalTasks) * 100 : 0;

  const projectsWithProgress = projects.map((p) => {
    const d = p.data as Record<string, unknown>;
    const stats = tasksByProject[p.id] ?? { total: 0, done: 0 };
    const progressPct =
      stats.total > 0 ? Math.round((stats.done / stats.total) * 100) : 0;
    return {
      projectId: p.id,
      name: (d['name'] as string) ?? '',
      status: (d['status'] as string) ?? 'planning',
      taskCount: stats.total,
      completedTasks: stats.done,
      progressPct,
    };
  });

  return c.json({
    totalProjects: projects.length,
    byStatus,
    taskStats: {
      total: totalTasks,
      todo: taskTodo,
      in_progress: taskInProgress,
      review: taskReview,
      done: taskDone,
    },
    completionRate,
    overdueTaskCount,
    projectsWithProgress,
  });
});

// ═══════════════════════════════════════════════════════════════
// AI Report Generation
// ═══════════════════════════════════════════════════════════════

// Schema context provided to the LLM
const SCHEMA_CONTEXT = `
entityRecords(id, tenantId, entityType, data JSONB, createdAt, updatedAt)
serviceTickets(id, tenantId, code, title, status, priority, assignedTo, createdAt)
vendors(id, tenantId, code, name, status, avgRating)
timeEntries(id, tenantId, userId, projectId, hours, date)
budgets(id, tenantId, name, totalAmount, status)
budgetLineItems(id, budgetId, category, plannedAmount, actualAmount)
priceLists(id, tenantId, name, type, currency)
contracts(id, tenantId, title, status, startDate, endDate)
payrollRuns(id, tenantId, period, status, totalGross, totalNet)
`.trim();

// Words that must not appear in AI-generated SQL
const DANGEROUS_KEYWORDS = /\b(INSERT|UPDATE|DELETE|DROP|TRUNCATE|ALTER|CREATE|REPLACE|GRANT|REVOKE)\b/i;

// ── POST /reports/ai-generate ─────────────────────────────────

reportsRouter.post('/ai-generate', aiLimit, async (c) => {
  const { db, tenantId } = c.get('tenantCtx');

  let body: { prompt?: string; maxRows?: number };
  try {
    body = await c.req.json<{ prompt?: string; maxRows?: number }>();
  } catch {
    return c.json({ error: 'Invalid JSON body' }, 400);
  }

  const prompt = body.prompt?.trim();
  if (!prompt) {
    return c.json({ error: 'prompt is required' }, 400);
  }

  const maxRows = body.maxRows ?? 500;

  const systemPrompt = [
    'You are a PostgreSQL expert for an ERP system.',
    `Given this schema:\n${SCHEMA_CONTEXT}`,
    `And a user question, generate a single valid SELECT query.`,
    `The tenant is always filtered with tenantId = '${tenantId}'.`,
    `Return ONLY a JSON object with no markdown fences:`,
    `{ "sql": string, "chartType": "bar"|"line"|"pie"|"table", "title": string, "xAxis"?: string, "yAxis"?: string }`,
    'Never include UPDATE/DELETE/INSERT/DROP/TRUNCATE/ALTER/CREATE statements.',
  ].join('\n');

  const userPrompt = `User question: ${prompt}`;

  let generatedSql: string;
  let chartType: string;
  let title: string;
  let xAxis: string | undefined;
  let yAxis: string | undefined;

  try {
    const completion = await sharedLlm.complete({
      system: systemPrompt,
      messages: [{ role: 'user', content: userPrompt }],
      maxTokens: 1024,
    });

    const rawText = completion.content
      .trim()
      .replace(/^```(?:json)?\n?/i, '')
      .replace(/\n?```$/i, '')
      .trim();

    const parsed = JSON.parse(rawText) as {
      sql: string;
      chartType: string;
      title: string;
      xAxis?: string;
      yAxis?: string;
    };

    generatedSql = parsed.sql;
    chartType = parsed.chartType;
    title = parsed.title;
    xAxis = parsed.xAxis;
    yAxis = parsed.yAxis;
  } catch (err) {
    return c.json(
      { error: 'Could not generate valid SQL', detail: String(err) },
      400,
    );
  }

  // Safety check — reject dangerous statements
  if (DANGEROUS_KEYWORDS.test(generatedSql)) {
    return c.json(
      { error: 'Could not generate valid SQL', detail: 'Generated SQL contains prohibited statements' },
      400,
    );
  }

  // Execute the generated SQL
  let rows: unknown[][];
  let columns: string[];

  try {
    const result = await db.execute(sql.raw(generatedSql));
    const allRows = result.rows as Record<string, unknown>[];

    if (allRows.length === 0) {
      columns = [];
      rows = [];
    } else {
      columns = Object.keys(allRows[0]!);
      rows = allRows.slice(0, maxRows).map((r) => columns.map((col) => r[col] ?? null));
    }
  } catch (err) {
    return c.json(
      { error: 'Could not generate valid SQL', detail: `Query execution failed: ${String(err)}` },
      400,
    );
  }

  return c.json({
    title,
    sql: generatedSql,
    chartType,
    xAxis,
    yAxis,
    columns,
    rows,
    rowCount: rows.length,
  });
});

// ── GET /reports/:id/export ───────────────────────────────────

reportsRouter.get('/:id/export', async (c) => {
  const { db, tenantId } = c.get('tenantCtx');
  const id = c.req.param('id');
  const format = c.req.query('format') ?? 'csv';

  try {
    // Fetch the saved report
    const reportRes = await db.execute(sql`
      SELECT config FROM "savedReports"
      WHERE id = ${id} AND "tenantId" = ${tenantId}
    `);
    if (!reportRes.rows[0]) {
      return c.json({ error: 'Report not found' }, 404);
    }

    const config = (reportRes.rows[0] as Record<string, unknown>)['config'] as ReportConfig;

    if (!config.entityType) {
      return c.json({ error: 'Report config is missing entityType' }, 400);
    }

    const listed = Array.isArray((config as unknown as ReportDefinition).fields);
    const dbRows =
      listed || (config.metrics ?? []).length > 0
        ? await runSaved(db, tenantId, config)
        : ((
            await db.execute(
              sql`SELECT * FROM ${sourceOf(tenantId, config.entityType)} WHERE ${whereOf(config.filters, config.dateRange)} LIMIT 10000`,
            )
          ).rows as Record<string, unknown>[]);

    if (format === 'csv') {
      // Build CSV
      const columns = dbRows.length > 0 ? Object.keys(dbRows[0]!) : [];

      function csvEscape(val: unknown): string {
        if (val === null || val === undefined) return '';
        const str = typeof val === 'object' ? JSON.stringify(val) : String(val);
        // Quote if contains comma, double-quote, or newline
        if (/[",\r\n]/.test(str)) {
          return `"${str.replace(/"/g, '""')}"`;
        }
        return str;
      }

      const lines: string[] = [];
      lines.push(columns.map(csvEscape).join(','));
      for (const row of dbRows) {
        lines.push(columns.map((col) => csvEscape(row[col])).join(','));
      }
      const csv = lines.join('\r\n');

      c.header('Content-Type', 'text/csv; charset=utf-8');
      c.header('Content-Disposition', `attachment; filename="report-${id}.csv"`);
      return c.text(csv, 200);
    }

    // Default: return JSON
    return c.json({ rows: dbRows, rowCount: dbRows.length });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return c.json({ error: message }, 500);
  }
});

// ═══════════════════════════════════════════════════════════════
// Saved Reports CRUD
// ═══════════════════════════════════════════════════════════════

// ── GET /reports/saved ────────────────────────────────────────

reportsRouter.get('/saved', async (c) => {
  const { db, tenantId } = c.get('tenantCtx');
  try {
    const res = await db.execute(sql`
      SELECT id, "tenantId", name, description, config, "createdBy", "isPublic", "createdAt", "updatedAt"
      FROM "savedReports"
      WHERE "tenantId" = ${tenantId}
      ORDER BY "createdAt" DESC
    `);
    return c.json(res.rows);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return c.json({ error: message }, 500);
  }
});

// ── POST /reports/saved ───────────────────────────────────────

reportsRouter.post('/saved', async (c) => {
  const { db, tenantId, identityId } = c.get('tenantCtx');
  try {
    const body = await c.req.json<{
      name: string;
      description?: string;
      config: ReportConfig;
      isPublic?: boolean;
    }>();

    if (!body.name || !body.config?.entityType) {
      return c.json({ error: 'name and config.entityType are required' }, 400);
    }

    const res = await db.execute(sql`
      INSERT INTO "savedReports" ("tenantId", name, description, config, "createdBy", "isPublic")
      VALUES (
        ${tenantId},
        ${body.name},
        ${body.description ?? null},
        ${JSON.stringify(body.config)}::jsonb,
        ${identityId},
        ${body.isPublic ?? false}
      )
      RETURNING *
    `);

    return c.json(res.rows[0], 201);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return c.json({ error: message }, 500);
  }
});

// ── GET /reports/saved/:id ────────────────────────────────────

reportsRouter.get('/saved/:id', async (c) => {
  const { db, tenantId } = c.get('tenantCtx');
  const id = c.req.param('id');
  try {
    const res = await db.execute(sql`
      SELECT * FROM "savedReports"
      WHERE id = ${id} AND "tenantId" = ${tenantId}
    `);
    if (!res.rows[0]) return c.json({ error: 'Report not found' }, 404);
    return c.json(res.rows[0]);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return c.json({ error: message }, 500);
  }
});

// ── PUT /reports/saved/:id ────────────────────────────────────

reportsRouter.put('/saved/:id', async (c) => {
  const { db, tenantId } = c.get('tenantCtx');
  const id = c.req.param('id');
  try {
    const body = await c.req.json<{
      name?: string;
      description?: string;
      config?: ReportConfig;
      isPublic?: boolean;
    }>();

    const res = await db.execute(sql`
      UPDATE "savedReports"
      SET
        name        = COALESCE(${body.name ?? null}, name),
        description = COALESCE(${body.description ?? null}, description),
        config      = COALESCE(${body.config ? JSON.stringify(body.config) : null}::jsonb, config),
        "isPublic"  = COALESCE(${body.isPublic ?? null}, "isPublic"),
        "updatedAt" = now()
      WHERE id = ${id} AND "tenantId" = ${tenantId}
      RETURNING *
    `);

    if (!res.rows[0]) return c.json({ error: 'Report not found' }, 404);
    return c.json(res.rows[0]);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return c.json({ error: message }, 500);
  }
});

// ── DELETE /reports/saved/:id ─────────────────────────────────

reportsRouter.delete('/saved/:id', async (c) => {
  const { db, tenantId } = c.get('tenantCtx');
  const id = c.req.param('id');
  try {
    const res = await db.execute(sql`
      DELETE FROM "savedReports"
      WHERE id = ${id} AND "tenantId" = ${tenantId}
      RETURNING id
    `);
    if (!res.rows[0]) return c.json({ error: 'Report not found' }, 404);
    return c.json({ deleted: true });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return c.json({ error: message }, 500);
  }
});

// ── POST /reports/saved/:id/run ───────────────────────────────
// Dynamically execute a saved report against entityRecords.

reportsRouter.post('/saved/:id/run', async (c) => {
  const { db, tenantId } = c.get('tenantCtx');
  const id = c.req.param('id');
  try {
    const reportRes = await db.execute(sql`
      SELECT config FROM "savedReports"
      WHERE id = ${id} AND "tenantId" = ${tenantId}
    `);
    if (!reportRes.rows[0]) return c.json({ error: 'Report not found' }, 404);

    const config = (reportRes.rows[0] as Record<string, unknown>)['config'] as ReportConfig;

    if (!config.entityType) {
      return c.json({ error: 'Report config is missing entityType' }, 400);
    }

    const rows = await runSaved(db, tenantId, config);

    return c.json({
      reportId: id,
      ranAt: new Date().toISOString(),
      rows,
      summary: { rowCount: rows.length },
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return c.json({ error: message }, 500);
  }
});

// ── GET /reports/saved/:id/schedules ──────────────────────────

reportsRouter.get('/saved/:id/schedules', async (c) => {
  const { db, tenantId } = c.get('tenantCtx');
  const id = c.req.param('id');
  try {
    const res = await db.execute(sql`
      SELECT rs.*
      FROM "reportSchedules" rs
      JOIN "savedReports" sr ON sr.id = rs."reportId"
      WHERE rs."reportId" = ${id}
        AND sr."tenantId" = ${tenantId}
      ORDER BY rs."createdAt" DESC
    `);
    return c.json(res.rows);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return c.json({ error: message }, 500);
  }
});

// ── POST /reports/saved/:id/schedules ─────────────────────────

reportsRouter.post('/saved/:id/schedules', async (c) => {
  const { db, tenantId } = c.get('tenantCtx');
  const id = c.req.param('id');
  try {
    const reportRes = await db.execute(sql`
      SELECT id FROM "savedReports" WHERE id = ${id} AND "tenantId" = ${tenantId}
    `);
    if (!reportRes.rows[0]) return c.json({ error: 'Report not found' }, 404);

    const body = await c.req.json<{ cronExpr: string; recipients: string[] }>();
    if (!body.cronExpr) return c.json({ error: 'cronExpr is required' }, 400);

    const recipients = Array.isArray(body.recipients) ? body.recipients : [];

    const res = await db.execute(sql`
      INSERT INTO "reportSchedules" ("tenantId", "reportId", "cronExpr", recipients)
      VALUES (
        ${tenantId},
        ${id},
        ${body.cronExpr},
        ${JSON.stringify(recipients)}::jsonb
      )
      RETURNING *
    `);

    return c.json(res.rows[0], 201);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return c.json({ error: message }, 500);
  }
});

// ── DELETE /reports/saved/:id/schedules/:scheduleId ───────────

reportsRouter.delete('/saved/:id/schedules/:scheduleId', async (c) => {
  const { db, tenantId } = c.get('tenantCtx');
  const id = c.req.param('id');
  const scheduleId = c.req.param('scheduleId');
  try {
    const res = await db.execute(sql`
      DELETE FROM "reportSchedules" rs
      USING "savedReports" sr
      WHERE rs.id = ${scheduleId}
        AND rs."reportId" = ${id}
        AND sr.id = rs."reportId"
        AND sr."tenantId" = ${tenantId}
      RETURNING rs.id
    `);
    if (!res.rows[0]) return c.json({ error: 'Schedule not found' }, 404);
    return c.json({ deleted: true });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return c.json({ error: message }, 500);
  }
});
