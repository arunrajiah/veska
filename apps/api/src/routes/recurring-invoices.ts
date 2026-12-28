import { Hono } from 'hono';
import { zValidator } from '@hono/zod-validator';
import { z } from 'zod';
import { sql } from 'drizzle-orm';
import type { Database } from '@veska/core';
import type { TenantContext } from '../middleware/tenant-context.js';
import { dispatchWebhookEvent } from '../middleware/webhook-events.js';

export const recurringInvoicesRouter = new Hono<{ Variables: TenantContext }>();

// ── Helpers ────────────────────────────────────────────────────

/** Inside a transaction the driver answers with a plain list instead of { rows }. */
const rowsOf = (r: unknown) => (r as { rows?: Record<string, unknown>[] }).rows ?? (r as Record<string, unknown>[]);

const MONTHS: Record<string, number> = { monthly: 1, quarterly: 3, annually: 12 };

/** The next day (YYYY-MM-DD) after `day`. Keeps the day of the month of `startDay`, or the last day of a shorter month. */
function nextDate(day: string, frequency: string, startDay: string): string {
  const d = new Date(`${day.slice(0, 10)}T00:00:00Z`);
  const months = MONTHS[frequency];
  if (!months) {
    d.setUTCDate(d.getUTCDate() + 7);
    return toDateString(d);
  }
  const wanted = Number(startDay.slice(8, 10));
  const lastDay = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + months + 1, 0));
  lastDay.setUTCDate(Math.min(wanted, lastDay.getUTCDate()));
  return toDateString(lastDay);
}

function toDateString(d: Date): string {
  return d.toISOString().slice(0, 10);
}

interface RecurringRow {
  id: string;
  tenantId: string;
  name: string;
  frequency: string;
  startDate: string;
  endDate: string | null;
  nextRunDate: string;
  templateData: {
    customerName: string;
    customerEmail?: string;
    amount: number;
    currency?: string;
    lineItems?: Record<string, unknown>[];
    dueInDays?: number;
    notes?: string;
  };
}

/** Creates a draft invoice for every template that is due, for one workspace or, from the hourly job, for all. */
export async function runDueRecurringInvoices(db: Database, tenantId?: string) {
  const scope = tenantId ? sql`AND "tenantId" = ${tenantId}` : sql``;
  const due = (
    await db.execute(sql`
      SELECT id, "tenantId", name, frequency, "templateData",
             "startDate"::text AS "startDate", "endDate"::text AS "endDate", "nextRunDate"::text AS "nextRunDate"
      FROM "recurringInvoices"
      WHERE "nextRunDate" <= CURRENT_DATE AND status = 'active' ${scope}
    `)
  ).rows as unknown as RecurringRow[];

  const today = toDateString(new Date());
  let invoicesCreated = 0;

  for (const rec of due) {
    const template = rec.templateData;
    const dueDate = new Date(`${today}T00:00:00Z`);
    dueDate.setUTCDate(dueDate.getUTCDate() + (template.dueInDays ?? 30));
    // Periods missed while the server was down are skipped, not billed all at once.
    let next = rec.nextRunDate;
    while (next <= today) next = nextDate(next, rec.frequency, rec.startDate);
    const completed = !!rec.endDate && next > rec.endDate;

    const created = await db.transaction(async (tx) => {
      // Moving the date first means two runs at the same moment cannot both bill it.
      const claimed = await tx.execute(sql`
        UPDATE "recurringInvoices"
        SET "lastRunDate" = ${today}, "totalRuns" = "totalRuns" + 1, "nextRunDate" = ${next},
            status = ${completed ? 'completed' : 'active'}, "updatedAt" = now()
        WHERE id = ${rec.id} AND "nextRunDate" = ${rec.nextRunDate}::date AND status = 'active'
        RETURNING id
      `);
      if (!rowsOf(claimed)[0]) return null;
      const data = {
        number: `INV-${Date.now()}`,
        customer_name: template.customerName,
        ...(template.customerEmail ? { customer_email: template.customerEmail } : {}),
        currency: template.currency ?? 'USD',
        issue_date: today,
        due_date: toDateString(dueDate),
        line_items: template.lineItems?.length
          ? template.lineItems
          : [{ description: rec.name, quantity: 1, unit_price: template.amount }],
        subtotal: template.amount,
        total: template.amount,
        ...(template.notes ? { notes: template.notes } : {}),
        status: 'draft',
        recurringInvoiceId: rec.id,
      };
      const inserted = await tx.execute(sql`
        INSERT INTO "entityRecords" ("tenantId", "entityType", data)
        VALUES (${rec.tenantId}::uuid, 'Invoice', ${JSON.stringify(data)}::jsonb)
        RETURNING id
      `);
      return String(rowsOf(inserted)[0]!['id']);
    });
    if (!created) continue;
    invoicesCreated++;
    dispatchWebhookEvent({
      tenantId: rec.tenantId,
      db,
      event: 'invoice.created',
      resourceId: created,
      data: { id: created, tenantId: rec.tenantId, status: 'draft', total: template.amount },
    });
  }

  return { processed: due.length, invoicesCreated };
}

// ── Validators ────────────────────────────────────────────────

const templateDataSchema = z.object({
  customerName: z.string().min(1),
  customerEmail: z.string().email().optional(),
  amount: z.number().positive(),
  currency: z.string().optional(),
  lineItems: z.array(z.record(z.unknown())).optional(),
  dueInDays: z.number().int().min(0).optional(),
  notes: z.string().optional(),
});

const createSchema = z.object({
  name: z.string().min(1),
  templateData: templateDataSchema,
  frequency: z.enum(['weekly', 'monthly', 'quarterly', 'annually']),
  startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'startDate must be YYYY-MM-DD'),
  endDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
});

const patchSchema = z.object({
  name: z.string().min(1).optional(),
  templateData: templateDataSchema.partial().optional(),
  frequency: z.enum(['weekly', 'monthly', 'quarterly', 'annually']).optional(),
  endDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
  status: z.enum(['active', 'paused']).optional(),
});

// ── GET / ─────────────────────────────────────────────────────

recurringInvoicesRouter.get('/', async (c) => {
  const { db, tenantId } = c.get('tenantCtx');
  const status = c.req.query('status');

  const result = await db.execute(sql`
    SELECT * FROM "recurringInvoices"
    WHERE "tenantId" = ${tenantId}
      ${status ? sql`AND "status" = ${status}` : sql``}
    ORDER BY "createdAt" DESC
  `);

  return c.json(result.rows ?? []);
});

// ── POST / ────────────────────────────────────────────────────

recurringInvoicesRouter.post('/', zValidator('json', createSchema), async (c) => {
  const { db, tenantId } = c.get('tenantCtx');
  const body = c.req.valid('json');

  const result = await db.execute(sql`
    INSERT INTO "recurringInvoices"
      ("tenantId", "name", "templateData", "frequency", "startDate", "endDate", "nextRunDate")
    VALUES
      (${tenantId}, ${body.name}, ${JSON.stringify(body.templateData)},
       ${body.frequency}, ${body.startDate}, ${body.endDate ?? null}, ${body.startDate})
    RETURNING *
  `);

  const row = result.rows?.[0];
  if (!row) return c.json({ error: 'Insert failed' }, 500);
  return c.json(row, 201);
});

// ── GET /:id ──────────────────────────────────────────────────

recurringInvoicesRouter.get('/:id{[0-9a-fA-F-]{36}}', async (c) => {
  const { db, tenantId } = c.get('tenantCtx');
  const id = c.req.param('id');

  const result = await db.execute(sql`
    SELECT * FROM "recurringInvoices" WHERE "id" = ${id}::uuid AND "tenantId" = ${tenantId}
  `);

  const row = result.rows?.[0];
  if (!row) return c.json({ error: 'Not found' }, 404);
  return c.json(row);
});

// ── PATCH /:id ────────────────────────────────────────────────

recurringInvoicesRouter.patch('/:id{[0-9a-fA-F-]{36}}', zValidator('json', patchSchema), async (c) => {
  const { db, tenantId } = c.get('tenantCtx');
  const id = c.req.param('id');
  const body = c.req.valid('json');

  const setClauses: any[] = [];
  if (body.name !== undefined) setClauses.push(sql`"name" = ${body.name}`);
  if (body.templateData !== undefined) setClauses.push(sql`"templateData" = "templateData" || ${JSON.stringify(body.templateData)}::jsonb`);
  if (body.frequency !== undefined) setClauses.push(sql`"frequency" = ${body.frequency}`);
  if (body.endDate !== undefined) setClauses.push(sql`"endDate" = ${body.endDate}`);
  if (body.status !== undefined) setClauses.push(sql`"status" = ${body.status}`);

  if (setClauses.length === 0) {
    return c.json({ error: 'No fields to update' }, 400);
  }

  setClauses.push(sql`"updatedAt" = now()`);

  const setFragment = setClauses.reduce((acc, clause, i) =>
    i === 0 ? clause : sql`${acc}, ${clause}`
  );

  const result = await db.execute(sql`
    UPDATE "recurringInvoices"
    SET ${setFragment}
    WHERE "id" = ${id}::uuid AND "tenantId" = ${tenantId}
    RETURNING *
  `);

  const row = result.rows?.[0];
  if (!row) return c.json({ error: 'Not found' }, 404);
  return c.json(row);
});

// ── DELETE /:id ───────────────────────────────────────────────

recurringInvoicesRouter.delete('/:id{[0-9a-fA-F-]{36}}', async (c) => {
  const { db, tenantId } = c.get('tenantCtx');
  const id = c.req.param('id');

  // Fetch first to check status
  const fetchResult = await db.execute(sql`
    SELECT "status" FROM "recurringInvoices" WHERE "id" = ${id}::uuid AND "tenantId" = ${tenantId}
  `);

  const row = fetchResult.rows?.[0] as { status: string } | undefined;
  if (!row) return c.json({ error: 'Not found' }, 404);
  if (row.status === 'active') {
    return c.json({ error: 'Cannot delete an active recurring invoice. Pause or cancel it first.' }, 422);
  }

  await db.execute(sql`
    DELETE FROM "recurringInvoices" WHERE "id" = ${id}::uuid AND "tenantId" = ${tenantId}
  `);

  return c.json({ deleted: true });
});

// ── POST /run-due ──────────────────────────────────

recurringInvoicesRouter.post('/run-due', async (c) => {
  const { db, tenantId } = c.get('tenantCtx');

  return c.json(await runDueRecurringInvoices(db, tenantId));
});
