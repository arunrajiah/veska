import { Hono, type Context } from 'hono';
import { eq, and, isNull, sql, inArray } from 'drizzle-orm';
import { schema } from '@veska/core';
import type { TenantContext } from '../middleware/tenant-context.js';
import { handleRouteError } from '../lib/api-error.js';

export const importExportRouter = new Hono<{ Variables: TenantContext }>();

type C = Context<{ Variables: TenantContext }>;
type Row = Record<string, unknown>;

// ── CSV utilities ────────────────────────────────────────────

function csvCell(value: unknown): string {
  if (value === null || value === undefined) return '';
  let str = value instanceof Date ? value.toISOString() : typeof value === 'object' ? JSON.stringify(value) : String(value);
  // A leading = + - @ would run as a formula when the file is opened in a spreadsheet.
  if (typeof value === 'string') str = str.replace(/^[=+\-@\t\r]/, "'$&");
  return /[",\r\n]/.test(str) ? `"${str.replace(/"/g, '""')}"` : str;
}

function toCSV(rows: Row[], columns: string[]): string {
  return [columns.join(','), ...rows.map((row) => columns.map((col) => csvCell(row[col])).join(','))].join('\n');
}

/** Reads quoted cells too, so commas and line breaks inside quotes stay in their cell. */
export function parseCSV(text: string): Record<string, string>[] {
  const table: string[][] = [];
  let cells: string[] = [];
  let cell = '';
  let quoted = false;
  const src = text.replace(/^\uFEFF/, '');
  for (let i = 0; i < src.length; i++) {
    const ch = src[i]!;
    if (quoted) {
      if (ch !== '"') cell += ch;
      else if (src[i + 1] === '"') { cell += '"'; i++; }
      else quoted = false;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') { cells.push(cell); cell = ''; }
    else if (ch === '\n') { cells.push(cell); table.push(cells); cells = []; cell = ''; }
    else if (ch !== '\r') cell += ch;
  }
  cells.push(cell);
  table.push(cells);

  const [headerRow, ...dataRows] = table.filter((r) => r.some((v) => v.trim()));
  if (!headerRow) return [];
  const headers = headerRow.map((h) => h.trim());
  return dataRows.map((r) =>
    Object.fromEntries(headers.map((h, i) => [h, (r[i] ?? '').trim().replace(/^'(?=[=+\-@])/, '')])),
  );
}

// ── Export ───────────────────────────────────────────────────
// GET /export/:kind?format=csv|json&from=YYYY-MM-DD&to=YYYY-MM-DD (by creation date, both days included)

const RECORD_EXPORTS: Record<string, { types: string[]; columns: string[] }> = {
  invoices: {
    types: ['Invoice'],
    columns: ['id', 'number', 'customer_name', 'issue_date', 'due_date', 'subtotal', 'tax', 'total', 'amount_paid', 'currency', 'status', 'createdAt'],
  },
  employees: {
    types: ['Employee'],
    columns: ['id', 'first_name', 'last_name', 'email', 'phone', 'department', 'title', 'hire_date', 'salary', 'status', 'createdAt'],
  },
  products: {
    types: ['Product', 'product'],
    columns: ['id', 'name', 'sku', 'category', 'unit_price', 'cost_price', 'unit_of_measure', 'description', 'createdAt'],
  },
  expenses: {
    types: ['Expense'],
    columns: ['id', 'description', 'employee_name', 'category', 'amount', 'currency', 'date', 'status', 'createdAt'],
  },
};
RECORD_EXPORTS['inventory'] = RECORD_EXPORTS['products']!;

const CONTACT_COLUMNS = ['id', 'name', 'email', 'phone', 'company', 'title', 'lifecycleStage', 'leadStatus', 'source', 'country', 'region', 'createdAt'];
const DEAL_COLUMNS = ['id', 'title', 'value', 'currency', 'stage', 'status', 'probability', 'contactName', 'expectedCloseDate', 'createdAt'];

const DAY = /^\d{4}-\d{2}-\d{2}$/;

async function loadExport(c: C, kind: string, from: string | null, to: string | null): Promise<{ columns: string[]; rows: Row[] } | null> {
  const { db, tenantId } = c.get('tenantCtx');
  const between = (col: ReturnType<typeof sql>) => sql`
    (${from}::date IS NULL OR ${col} >= ${from}::date) AND (${to}::date IS NULL OR ${col} < ${to}::date + 1)`;

  if (kind === 'contacts' || kind === 'leads') {
    const result = await db.execute(sql`
      SELECT * FROM "crmContacts" WHERE "tenantId" = ${tenantId}
        AND ${kind === 'leads' ? sql`"lifecycleStage" = 'lead'` : sql`"lifecycleStage" <> 'lead'`}
        AND ${between(sql`"createdAt"`)}
      ORDER BY "createdAt" DESC
    `);
    return { columns: CONTACT_COLUMNS, rows: result.rows as Row[] };
  }
  if (kind === 'deals') {
    const result = await db.execute(sql`
      SELECT d.*, s.name AS stage, ct.name AS "contactName" FROM "crmDeals" d
      LEFT JOIN "dealStages" s ON s.id = d."stageId"
      LEFT JOIN "crmContacts" ct ON ct.id = d."contactId" AND ct."tenantId" = d."tenantId"
      WHERE d."tenantId" = ${tenantId} AND ${between(sql`d."createdAt"`)}
      ORDER BY d."createdAt" DESC
    `);
    return { columns: DEAL_COLUMNS, rows: result.rows as Row[] };
  }

  const spec = RECORD_EXPORTS[kind];
  if (!spec) return null;
  const records = await db.query.entityRecords.findMany({
    where: and(
      eq(schema.entityRecords.tenantId, tenantId),
      inArray(schema.entityRecords.entityType, spec.types),
      isNull(schema.entityRecords.deletedAt),
      between(sql`${schema.entityRecords.createdAt}`),
    ),
    orderBy: (t, { desc }) => [desc(t.createdAt)],
  });
  const rows: Row[] = records.map((r) => ({ ...(r.data as Row), id: r.id, createdAt: r.createdAt }));
  if (spec.types.includes('Product')) for (const r of rows) r['unit_price'] ??= r['basePrice'];
  if (kind === 'invoices') {
    // Invoices made for a contact only store its id.
    const ids = [...new Set(rows.filter((r) => !r['customer_name'] && r['customer_id']).map((r) => String(r['customer_id'])))];
    const names = new Map(
      ids.length
        ? (await db.execute(sql`
            SELECT id, name FROM "crmContacts"
            WHERE "tenantId" = ${tenantId} AND id IN (${sql.join(ids.map((i) => sql`${i}`), sql`, `)})
          `)).rows.map((r) => [String((r as Row)['id']), (r as Row)['name']])
        : [],
    );
    for (const r of rows) r['customer_name'] ||= r['clientName'] ?? names.get(String(r['customer_id'])) ?? '';
  }
  return { columns: spec.columns, rows };
}

importExportRouter.get('/export/:kind', async (c) => {
  try {
    const kind = c.req.param('kind');
    const format = (c.req.query('format') ?? 'csv').toLowerCase();
    if (format !== 'csv' && format !== 'json') return c.json({ error: 'format must be csv or json' }, 400);
    const from = c.req.query('from') || null;
    const to = c.req.query('to') || null;
    if ((from && !DAY.test(from)) || (to && !DAY.test(to))) {
      return c.json({ error: 'from and to must be dates like 2025-01-31' }, 400);
    }

    const data = await loadExport(c, kind, from, to);
    if (!data) return c.json({ error: `There is no export for ${kind}` }, 404);

    c.header('Content-Disposition', `attachment; filename="${kind}.${format}"`);
    if (format === 'json') {
      return c.json(data.rows.map((r) => Object.fromEntries(data.columns.map((col) => [col, r[col] ?? null]))));
    }
    c.header('Content-Type', 'text/csv; charset=utf-8');
    return c.body(toCSV(data.rows, data.columns));
  } catch (err) {
    return handleRouteError(c, err, 'GET /import-export/export');
  }
});

// ── Import ───────────────────────────────────────────────────

/** Number from a cell, or null when it is not one. Blank gives undefined. */
function cellNumber(value: string | undefined): number | null | undefined {
  if (!value) return undefined;
  const n = Number(value.replace(/[,\s]/g, ''));
  return Number.isFinite(n) ? n : null;
}

async function readRows(c: C): Promise<Record<string, string>[] | string> {
  const file = (await c.req.parseBody())['file'];
  if (!file || typeof file === 'string') return 'file field is required';
  const rows = parseCSV(await file.text());
  if (!rows.length) return 'The file has no rows below its header line';
  if (!('name' in rows[0]!)) return 'The first line of the file must name its columns, and one of them must be "name"';
  return rows;
}

const firstLine = (err: unknown) => (err instanceof Error ? err.message : String(err)).split('\n')[0];

importExportRouter.post('/import/employees', async (c) => {
  try {
    const { db, tenantId, identityId } = c.get('tenantCtx');
    const rows = await readRows(c);
    if (typeof rows === 'string') return c.json({ error: rows }, 400);
    let imported = 0;
    let skipped = 0;
    const errors: string[] = [];

    const existing = await db.execute(sql`
      SELECT lower(data->>'email') AS email FROM "entityRecords"
      WHERE "tenantId" = ${tenantId} AND "entityType" = 'Employee' AND "deletedAt" IS NULL
    `);
    const seen = new Set(existing.rows.map((r) => String((r as Row)['email'])));

    for (const row of rows) {
      const name = row['name'] ?? '';
      const email = (row['email'] ?? '').toLowerCase();
      if (!name || !email || seen.has(email)) { skipped++; continue; }
      const salary = cellNumber(row['salary']);
      if (salary === null) { errors.push(`Row "${name}": salary is not a number`); continue; }

      const [firstName, ...rest] = name.split(/\s+/);
      try {
        await db.insert(schema.entityRecords).values({
          tenantId,
          entityType: 'Employee',
          data: {
            first_name: firstName,
            last_name: rest.join(' ') || undefined,
            email,
            phone: row['phone'] || undefined,
            department: row['department'] || undefined,
            title: row['role'] || row['title'] || undefined,
            salary,
            hire_date: row['startDate'] || row['hire_date'] || undefined,
            status: 'active',
            source: 'csv_import',
          },
          createdBy: identityId,
        });
        seen.add(email);
        imported++;
      } catch (err) {
        errors.push(`Row "${name}": ${firstLine(err)}`);
      }
    }

    return c.json({ imported, skipped, errors });
  } catch (err) {
    return handleRouteError(c, err, 'POST /import/employees');
  }
});

async function importPeople(c: C, stage: 'contact' | 'lead') {
  const { db, tenantId } = c.get('tenantCtx');
  const rows = await readRows(c);
  if (typeof rows === 'string') return c.json({ error: rows }, 400);
  let imported = 0;
  let skipped = 0;
  const errors: string[] = [];

  for (const row of rows) {
    const name = (row['name'] ?? '').replace(/\s+/g, ' ');
    const email = (row['email'] ?? '').toLowerCase();
    if (!name || !email) { skipped++; continue; }

    try {
      // Skip emails that already exist so re-importing a file is idempotent.
      const inserted = await db.execute(sql`
        INSERT INTO "crmContacts" ("tenantId", name, email, phone, company, title, source, "lifecycleStage")
        SELECT ${tenantId}, ${name}, ${email},
          ${row['phone'] || null}, ${row['company'] || null}, ${row['role'] || row['title'] || null}, 'csv_import', ${stage}
        WHERE NOT EXISTS (
          SELECT 1 FROM "crmContacts" WHERE "tenantId" = ${tenantId} AND lower(email) = ${email}
        )
        RETURNING id
      `);
      if (inserted.rows.length) imported++;
      else skipped++;
    } catch (err) {
      errors.push(`Row "${name}": ${firstLine(err)}`);
    }
  }

  return c.json({ imported, skipped, errors });
}

importExportRouter.post('/import/contacts', async (c) => {
  try {
    return await importPeople(c, 'contact');
  } catch (err) {
    return handleRouteError(c, err, 'POST /import/contacts');
  }
});

importExportRouter.post('/import/leads', async (c) => {
  try {
    return await importPeople(c, 'lead');
  } catch (err) {
    return handleRouteError(c, err, 'POST /import/leads');
  }
});

async function importProducts(c: C) {
  const { db, tenantId, identityId } = c.get('tenantCtx');
  const rows = await readRows(c);
  if (typeof rows === 'string') return c.json({ error: rows }, 400);
  let imported = 0;
  let skipped = 0;
  const errors: string[] = [];

  const [existing, warehouses] = await Promise.all([
    db.execute(sql`
      SELECT lower(data->>'sku') AS sku FROM "entityRecords"
      WHERE "tenantId" = ${tenantId} AND "entityType" IN ('Product', 'product') AND "deletedAt" IS NULL
    `),
    db.execute(sql`
      SELECT id FROM "entityRecords"
      WHERE "tenantId" = ${tenantId} AND "entityType" = 'Warehouse' AND "deletedAt" IS NULL
      ORDER BY "createdAt" ASC LIMIT 1
    `),
  ]);
  const seen = new Set(existing.rows.map((r) => String((r as Row)['sku'])));
  const warehouseId = (warehouses.rows[0] as Row | undefined)?.['id'];
  let withoutStock = 0;

  for (const row of rows) {
    const name = row['name'] ?? '';
    const sku = row['sku'] ?? '';
    if (!name || (sku && seen.has(sku.toLowerCase()))) { skipped++; continue; }
    const price = cellNumber(row['price'] || row['unit_price']);
    const cost = cellNumber(row['cost_price'] || row['costPrice']);
    const stock = cellNumber(row['stock']);
    if (price === null || cost === null || stock === null) {
      errors.push(`Row "${name}": price, cost and stock must be numbers`);
      continue;
    }

    try {
      await db.transaction(async (tx) => {
        const [product] = await tx
          .insert(schema.entityRecords)
          .values({
            tenantId,
            entityType: 'Product',
            data: {
              name,
              sku,
              category: row['category'] || undefined,
              description: row['description'] || undefined,
              unit_price: price,
              cost_price: cost,
              status: 'active',
              source: 'csv_import',
            },
            createdBy: identityId,
          })
          .returning({ id: schema.entityRecords.id });
        if (!product || !stock || stock < 0) return;
        if (!warehouseId) { withoutStock++; return; }
        await tx.insert(schema.entityRecords).values({
          tenantId,
          entityType: 'StockMovement',
          data: { type: 'in', product_id: product.id, product_name: name, warehouse_id: String(warehouseId), quantity: stock, reference: 'Opening stock' },
          createdBy: identityId,
        });
      });
      if (sku) seen.add(sku.toLowerCase());
      imported++;
    } catch (err) {
      errors.push(`Row "${name}": ${firstLine(err)}`);
    }
  }

  if (withoutStock) errors.push(`Stock was not recorded for ${withoutStock} products because there is no warehouse yet`);
  return c.json({ imported, skipped, errors });
}

for (const path of ['/import/products', '/import/inventory']) {
  importExportRouter.post(path, async (c) => {
    try {
      return await importProducts(c);
    } catch (err) {
      return handleRouteError(c, err, `POST ${path}`);
    }
  });
}
