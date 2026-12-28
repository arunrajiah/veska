import { Hono } from 'hono';
import { zValidator } from '@hono/zod-validator';
import { z } from 'zod';
import { eq, and, isNull, sql, inArray } from 'drizzle-orm';
import { schema } from '@veska/core';
import { sharedQueueService, sharedDb } from '../shared.js';
import type { TenantContext } from '../middleware/tenant-context.js';
import { dispatchWebhookEvent } from '../middleware/webhook-events.js';
import { checkApprovalRequired } from '../lib/approval-gate.js';
import { sendInvoiceSentEmail } from '../lib/notification-mailer.js';
import { logAudit } from './audit.js';
import { computeDiff, redactDiff } from '../lib/diff.js';
import { calculateNextRun } from '../services/recurring-invoice.service.js';
import { applyPayment, balanceOf } from '../lib/invoice-money.js';
import { companyName } from '../lib/company.js';
import { accountingRouter } from './accounting.js';

export const financeRouter = new Hono<{ Variables: TenantContext }>();

async function customerEmailOf(tenantId: string, customerId: unknown): Promise<string | undefined> {
  if (typeof customerId !== 'string') return undefined;
  const found = await sharedDb.execute(sql`
    SELECT email FROM "crmContacts" WHERE "tenantId" = ${tenantId} AND (id::text = ${customerId} OR lower(email) = lower(${customerId})) LIMIT 1
  `);
  return (found.rows[0]?.['email'] as string | null) ?? undefined;
}

async function contactByEmail(tenantId: string, email: string): Promise<string | undefined> {
  const found = await sharedDb.execute(sql`SELECT id FROM "crmContacts" WHERE "tenantId" = ${tenantId} AND lower(email) = lower(${email}) LIMIT 1`);
  return (found.rows[0]?.['id'] as string | undefined) ?? undefined;
}

type InvoiceRow = typeof schema.entityRecords.$inferSelect;

/** Invoices made for a contact only store its id, so its name is added for display. */
async function withCustomerNames(tenantId: string, records: InvoiceRow[]): Promise<InvoiceRow[]> {
  const idOf = (r: InvoiceRow) => {
    const d = r.data as Record<string, unknown>;
    return !d['customer_name'] && !d['clientName'] && typeof d['customer_id'] === 'string' ? d['customer_id'] : null;
  };
  const ids = [...new Set(records.map(idOf).filter((v): v is string => !!v))];
  if (!ids.length) return records;
  const found = await sharedDb.execute(sql`
    SELECT id, name, email FROM "crmContacts" WHERE "tenantId" = ${tenantId} AND id IN (${sql.join(ids.map((i) => sql`${i}`), sql`, `)})
  `);
  const names = new Map(found.rows.map((r) => [String(r['id']), r]));
  return records.map((r) => {
    const contact = names.get(idOf(r) ?? '');
    return contact ? { ...r, data: { ...(r.data as object), customer_name: contact['name'], customer_email: contact['email'] ?? undefined } } : r;
  });
}

// ── Invoices ──────────────────────────────────────────────────

const invoicesQuerySchema = z.object({
  status: z.string().optional(),
  customer_id: z.string().optional(),
  limit: z.coerce.number().min(1).max(100).default(50),
  offset: z.coerce.number().min(0).default(0),
});

financeRouter.get('/invoices', zValidator('query', invoicesQuerySchema), async (c) => {
  const { db, tenantId } = c.get('tenantCtx');
  const { status, customer_id: customerId } = c.req.valid('query');

  const conditions = [
    eq(schema.entityRecords.tenantId, tenantId),
    eq(schema.entityRecords.entityType, 'Invoice'),
    isNull(schema.entityRecords.deletedAt),
  ];

  if (status) {
    conditions.push(sql`${schema.entityRecords.data}->>'status' = ${status}`);
  }
  if (customerId) {
    conditions.push(sql`${schema.entityRecords.data}->>'customer_id' = ${customerId}`);
  }

  const records = await db.query.entityRecords.findMany({
    where: and(...conditions),
    orderBy: (t, { desc }) => [desc(t.createdAt)],
  });

  return c.json(await withCustomerNames(tenantId, records));
});

const lineItemSchema = z.object({
  description: z.string().min(1),
  quantity: z.number().positive(),
  unit_price: z.number().nonnegative(),
  /** Percent, for example 20. */
  tax_rate: z.number().min(0).max(100).optional(),
});

financeRouter.post(
  '/invoices',
  zValidator(
    'json',
    z.object({
      number: z.string().optional(),
      // Either a contact, or just a name and email address.
      customer_id: z.string().min(1).optional(),
      customer_name: z.string().trim().min(1).max(200).optional(),
      customer_email: z.string().email().optional(),
      issue_date: z.string(),
      due_date: z.string(),
      line_items: z.array(lineItemSchema).min(1),
      currency: z.string().default('USD'),
      notes: z.string().optional(),
    }).refine((b) => b.customer_id || b.customer_name, 'Say who the invoice is for'),
  ),
  async (c) => {
    const { db, tenantId, identityId } = c.get('tenantCtx');
    const body = c.req.valid('json');
    if (!body.customer_id && body.customer_email) {
      const found = await contactByEmail(tenantId, body.customer_email);
      if (found) body.customer_id = found;
    }

    const round = (n: number) => Math.round(n * 100) / 100;
    const subtotal = round(body.line_items.reduce((sum, item) => sum + item.quantity * item.unit_price, 0));
    const taxTotal = round(body.line_items.reduce((sum, i) => sum + (i.quantity * i.unit_price * (i.tax_rate ?? 0)) / 100, 0));
    const total = round(subtotal + taxTotal);

    const invoiceNumber = body.number ?? `INV-${Date.now()}`;

    const data = {
      ...body,
      number: invoiceNumber,
      subtotal,
      ...(taxTotal ? { tax_total: taxTotal } : {}),
      total,
      status: 'draft',
    };

    const [record] = await db
      .insert(schema.entityRecords)
      .values({ tenantId, entityType: 'Invoice', data, createdBy: identityId })
      .returning();

    if (record) {
      dispatchWebhookEvent({
        tenantId,
        db,
        event: 'invoice.created',
        resourceId: record.id,
        data: { id: record.id, tenantId, status: 'draft', total },
      });
    }

    return c.json(record, 201);
  },
);

financeRouter.get('/invoices/:id{[0-9a-fA-F-]{36}}', async (c) => {
  const id = c.req.param('id');
  const { db, tenantId } = c.get('tenantCtx');

  const record = await db.query.entityRecords.findFirst({
    where: and(
      eq(schema.entityRecords.tenantId, tenantId),
      eq(schema.entityRecords.entityType, 'Invoice'),
      eq(schema.entityRecords.id, id),
      isNull(schema.entityRecords.deletedAt),
    ),
  });

  if (!record) return c.json({ error: 'Invoice not found' }, 404);
  return c.json({ ...(await withCustomerNames(tenantId, [record]))[0], seller: await companyName(tenantId) });
});

// ── Bulk Invoice Operations ───────────────────────────────────

financeRouter.post(
  '/invoices/bulk',
  zValidator(
    'json',
    z.object({
      ids: z.array(z.string()).min(1),
      action: z.enum(['send', 'void', 'delete']),
    }),
  ),
  async (c) => {
    const { db, tenantId, identityId } = c.get('tenantCtx');
    const { ids, action } = c.req.valid('json');

    let processed = 0;
    const failed: { id: string; error: string }[] = [];

    for (const id of ids) {
      try {
        const invoice = await db.query.entityRecords.findFirst({
          where: and(
            eq(schema.entityRecords.tenantId, tenantId),
            eq(schema.entityRecords.entityType, 'Invoice'),
            eq(schema.entityRecords.id, id),
            isNull(schema.entityRecords.deletedAt),
          ),
        });

        if (!invoice) {
          failed.push({ id, error: 'Invoice not found' });
          continue;
        }

        const invoiceData = invoice.data as Record<string, unknown>;

        if (action === 'send') {
          const approvalCheck = await checkApprovalRequired(
            db, tenantId, 'invoice', id, identityId,
            typeof invoiceData['total'] === 'number' ? invoiceData['total'] : undefined,
          );
          const newStatus = approvalCheck.required ? 'pending_approval' : 'sent';
          await db
            .update(schema.entityRecords)
            .set({
              data: { ...invoiceData, status: newStatus, sent_at: new Date().toISOString() },
              updatedAt: new Date(),
            })
            .where(eq(schema.entityRecords.id, id));
        } else if (invoiceData['status'] === 'paid' || Number(invoiceData['amount_paid'] ?? 0) > 0) {
          failed.push({ id, error: 'This invoice has payments, so it cannot be voided or deleted' });
          continue;
        } else if (action === 'void') {
          await db
            .update(schema.entityRecords)
            .set({
              data: { ...invoiceData, status: 'void' },
              updatedAt: new Date(),
            })
            .where(eq(schema.entityRecords.id, id));
        } else if (action === 'delete') {
          await db
            .update(schema.entityRecords)
            .set({ deletedAt: new Date(), updatedAt: new Date() })
            .where(eq(schema.entityRecords.id, id));
        }

        processed++;
      } catch (err) {
        failed.push({ id, error: err instanceof Error ? err.message : 'Unknown error' });
      }
    }

    return c.json({ processed, failed });
  },
);

// ── Invoice Export ────────────────────────────────────────────

financeRouter.get('/invoices/export', async (c) => {
  const { db, tenantId } = c.get('tenantCtx');
  const format = c.req.query('format') ?? 'csv';
  const idsParam = c.req.query('ids');

  if (format !== 'csv') {
    return c.json({ error: 'Only csv format is supported' }, 400);
  }

  const conditions = [
    eq(schema.entityRecords.tenantId, tenantId),
    eq(schema.entityRecords.entityType, 'Invoice'),
    isNull(schema.entityRecords.deletedAt),
  ];

  if (idsParam) {
    const idList = idsParam.split(',').map((s) => s.trim()).filter(Boolean);
    if (idList.length > 0) {
      conditions.push(inArray(schema.entityRecords.id, idList));
    }
  }

  const records = await withCustomerNames(tenantId, await db.query.entityRecords.findMany({ where: and(...conditions) }));

  const header = 'Invoice #,Customer,Date,Due Date,Amount,Paid,Currency,Status\n';
  const rows = records.map((r) => {
    const d = r.data as Record<string, unknown>;
    const number = String(d['number'] ?? d['invoiceNumber'] ?? r.id.slice(0, 8).toUpperCase());
    const customer = String(d['customer_name'] ?? d['clientName'] ?? d['customer'] ?? '');
    const date = String(d['issue_date'] ?? d['issuedAt'] ?? r.createdAt ?? '').slice(0, 10);
    const dueDate = String(d['due_date'] ?? d['dueDate'] ?? '').slice(0, 10);
    const amount = String(d['total'] ?? '0');
    const status = String(d['status'] ?? 'draft');
    return [number, customer, date, dueDate, amount, String(d['amount_paid'] ?? (status === 'paid' ? amount : 0)), String(d['currency'] ?? 'USD'), status]
      .map((v) => `"${v.replace(/^[=+\-@\t\r]/, "'$&").replace(/"/g, '""')}"`)
      .join(',');
  });

  const csv = header + rows.join('\n');

  c.header('Content-Type', 'text/csv');
  c.header('Content-Disposition', 'attachment; filename="invoices.csv"');
  return c.body(csv);
});

financeRouter.patch('/invoices/:id/send', async (c) => {
  const id = c.req.param('id');
  const { db, tenantId, identityId } = c.get('tenantCtx');

  const invoice = await db.query.entityRecords.findFirst({
    where: and(
      eq(schema.entityRecords.tenantId, tenantId),
      eq(schema.entityRecords.entityType, 'Invoice'),
      eq(schema.entityRecords.id, id),
      isNull(schema.entityRecords.deletedAt),
    ),
  });

  if (!invoice) return c.json({ error: 'Invoice not found' }, 404);

  const invoiceData = invoice.data as Record<string, unknown>;
  const invoiceTotal = typeof invoiceData['total'] === 'number' ? invoiceData['total'] : undefined;

  // Check if an approval chain is configured for invoices
  const approvalCheck = await checkApprovalRequired(db, tenantId, 'invoice', id, identityId, invoiceTotal);
  if (approvalCheck.required) {
    const afterData = { ...invoiceData, status: 'pending_approval' };
    const [pendingInvoice] = await db
      .update(schema.entityRecords)
      .set({
        data: afterData,
        updatedAt: new Date(),
      })
      .where(eq(schema.entityRecords.id, id))
      .returning();

    const diff = redactDiff(computeDiff(invoiceData, afterData));
    void logAudit(sharedDb, {
      tenantId,
      actorId: identityId,
      actorType: 'user',
      action: 'update',
      entityType: 'Invoice',
      entityId: id,
      before: invoiceData,
      after: afterData,
      diff,
    });

    return c.json({ status: 'pending_approval', approvalTriggerId: approvalCheck.triggerId, invoice: pendingInvoice });
  }

  const sentData = { ...invoiceData, status: 'sent', sent_at: new Date().toISOString() };
  const [updated] = await db
    .update(schema.entityRecords)
    .set({
      data: sentData,
      updatedAt: new Date(),
    })
    .where(eq(schema.entityRecords.id, id))
    .returning();

  const sendDiff = redactDiff(computeDiff(invoiceData, sentData));
  void logAudit(sharedDb, {
    tenantId,
    actorId: identityId,
    actorType: 'user',
    action: 'update',
    entityType: 'Invoice',
    entityId: id,
    before: invoiceData,
    after: sentData,
    diff: sendDiff,
  });

  dispatchWebhookEvent({
    tenantId,
    db,
    event: 'invoice.sent',
    resourceId: id,
    data: { id, tenantId, status: 'sent' },
  });

  // Send invoice email to customer (fire-and-forget)
  void (async () => {
    try {
      const customerEmail =
        (invoiceData['customerEmail'] as string | undefined) ??
        (invoiceData['customer_email'] as string | undefined) ??
        ((invoiceData['customer'] as Record<string, unknown> | undefined)?.['email'] as string | undefined) ??
        (await customerEmailOf(tenantId, invoiceData['customer_id']));

      if (!customerEmail) return;

      const portalBaseUrl = process.env['PORTAL_BASE_URL'] ?? 'http://localhost:3000';
      const portalUrl = `${portalBaseUrl}/invoices/${id}`;

      await sendInvoiceSentEmail({
        tenantId,
        to: customerEmail,
        customerName:
          (invoiceData['customer_name'] as string | undefined) ??
          (invoiceData['clientName'] as string | undefined) ??
          ((invoiceData['customer'] as Record<string, unknown> | undefined)?.['name'] as string | undefined) ??
          'Valued Customer',
        invoiceNumber: (invoiceData['number'] as string | undefined) ?? id,
        amount: (invoiceData['total'] as number | undefined) ?? 0,
        currency: (invoiceData['currency'] as string | undefined) ?? 'USD',
        dueDate: (invoiceData['due_date'] as string | undefined) ?? '',
        portalUrl,
      });
    } catch (err) {
      console.error('[finance] invoice sent email failed:', err);
    }
  })();

  return c.json(updated);
});

// The database posts the journal entry when the invoice changes (migration 0041).
financeRouter.patch(
  '/invoices/:id/mark-paid',
  zValidator(
    'json',
    z.object({
      // Left out: whatever is still owed.
      amount: z.number().positive().optional(),
      payment_date: z.string().regex(/^\d{4}-\d{2}-\d{2}/),
      method: z.string().max(100).optional(),
    }),
  ),
  async (c) => {
    const id = c.req.param('id');
    const { db, tenantId, identityId } = c.get('tenantCtx');
    const { amount, payment_date, method } = c.req.valid('json');
    const paymentDay = payment_date.slice(0, 10);

    const outcome = await db.transaction(async (tx) => {
      const [invoice] = await tx.select().from(schema.entityRecords).where(and(
        eq(schema.entityRecords.tenantId, tenantId),
        eq(schema.entityRecords.entityType, 'Invoice'),
        eq(schema.entityRecords.id, id),
        isNull(schema.entityRecords.deletedAt),
      )).for('update');
      if (!invoice) return { error: 'Invoice not found', status: 404 as const };
      const before = invoice.data as Record<string, unknown>;
      const next = applyPayment(before, { amount, date: paymentDay, method });
      if ('error' in next) return { error: next.error, status: 409 as const };
      const [updated] = await tx
        .update(schema.entityRecords)
        .set({ data: next.data, updatedAt: new Date() })
        .where(eq(schema.entityRecords.id, id))
        .returning();
      return { before, after: next.data, updated, paid: next.paid };
    });
    if ('error' in outcome) return c.json({ error: outcome.error }, outcome.status);

    void logAudit(sharedDb, {
      tenantId,
      actorId: identityId,
      actorType: 'user',
      action: 'update',
      entityType: 'Invoice',
      entityId: id,
      before: outcome.before,
      after: outcome.after,
      diff: redactDiff(computeDiff(outcome.before, outcome.after)),
    });

    if (outcome.after['status'] === 'paid') {
      dispatchWebhookEvent({
        tenantId,
        db,
        event: 'invoice.paid',
        resourceId: id,
        data: { id, tenantId, status: 'paid', amount: outcome.paid, payment_date: paymentDay, method },
      });
    }
    return c.json({ invoice: outcome.updated, paid: outcome.paid, balance: balanceOf(outcome.after) });
  },
);

// ── Accounting ────────────────────────────────────────────────

financeRouter.route('/', accountingRouter);

// ── Recurring invoice schedules ───────────────────────────────

const recurringScheduleBodySchema = z.object({
  frequency: z.enum(['weekly', 'monthly', 'quarterly', 'yearly']),
  dayOfMonth: z.number().int().min(1).max(31).optional(),
  startDate: z.string().optional(), // ISO date string
  enabled: z.boolean().default(true),
});

/** GET /recurring-schedules: every invoice that repeats, with the invoice it copies */
financeRouter.get('/recurring-schedules', async (c) => {
  const { db, tenantId } = c.get('tenantCtx');
  const schedules = await db.query.recurringInvoiceSchedules.findMany({
    where: eq(schema.recurringInvoiceSchedules.tenantId, tenantId),
  });
  const ids = schedules.map((s) => s.templateInvoiceId);
  const invoices = ids.length
    ? await db.query.entityRecords.findMany({
        where: and(eq(schema.entityRecords.tenantId, tenantId), inArray(schema.entityRecords.id, ids)),
      })
    : [];
  const byId = new Map(invoices.map((i) => [i.id, i.data as Record<string, unknown>]));
  return c.json(
    schedules.map((s) => {
      const invoice = byId.get(s.templateInvoiceId);
      return {
        ...s,
        invoiceNumber: invoice?.['number'] ?? null,
        customerName: invoice?.['customer_name'] ?? null,
      };
    }),
  );
});

/** GET /invoices/:id/recurring — get the recurring schedule for an invoice */
financeRouter.get('/invoices/:id/recurring', async (c) => {
  const id = c.req.param('id');
  const { db, tenantId } = c.get('tenantCtx');

  const schedule = await db.query.recurringInvoiceSchedules.findFirst({
    where: and(
      eq(schema.recurringInvoiceSchedules.tenantId, tenantId),
      eq(schema.recurringInvoiceSchedules.templateInvoiceId, id),
    ),
  });

  if (!schedule) return c.json(null);
  return c.json(schedule);
});

/** POST /invoices/:id/recurring — create or update recurring schedule */
financeRouter.post(
  '/invoices/:id/recurring',
  zValidator('json', recurringScheduleBodySchema),
  async (c) => {
    const id = c.req.param('id');
    const { db, tenantId } = c.get('tenantCtx');
    const body = c.req.valid('json');

    // Verify the invoice exists and belongs to this tenant
    const invoice = await db.query.entityRecords.findFirst({
      where: and(
        eq(schema.entityRecords.tenantId, tenantId),
        eq(schema.entityRecords.entityType, 'Invoice'),
        eq(schema.entityRecords.id, id),
        isNull(schema.entityRecords.deletedAt),
      ),
    });

    if (!invoice) return c.json({ error: 'Invoice not found' }, 404);

    const startDate = body.startDate ? new Date(body.startDate) : new Date();
    const nextRunAt = calculateNextRun(body.frequency, startDate);

    // Upsert: check for existing schedule
    const existing = await db.query.recurringInvoiceSchedules.findFirst({
      where: and(
        eq(schema.recurringInvoiceSchedules.tenantId, tenantId),
        eq(schema.recurringInvoiceSchedules.templateInvoiceId, id),
      ),
    });

    let schedule;
    if (existing) {
      const [updated] = await db
        .update(schema.recurringInvoiceSchedules)
        .set({
          frequency: body.frequency,
          dayOfMonth: body.dayOfMonth ?? null,
          nextRunAt,
          enabled: body.enabled,
          updatedAt: new Date(),
        })
        .where(eq(schema.recurringInvoiceSchedules.id, existing.id))
        .returning();
      schedule = updated;
    } else {
      const [created] = await db
        .insert(schema.recurringInvoiceSchedules)
        .values({
          tenantId,
          templateInvoiceId: id,
          frequency: body.frequency,
          dayOfMonth: body.dayOfMonth ?? null,
          nextRunAt,
          enabled: body.enabled,
        })
        .returning();
      schedule = created;
    }

    return c.json(schedule, existing ? 200 : 201);
  },
);

/** DELETE /invoices/:id/recurring — disable or delete recurring schedule */
financeRouter.delete('/invoices/:id/recurring', async (c) => {
  const id = c.req.param('id');
  const { db, tenantId } = c.get('tenantCtx');

  const existing = await db.query.recurringInvoiceSchedules.findFirst({
    where: and(
      eq(schema.recurringInvoiceSchedules.tenantId, tenantId),
      eq(schema.recurringInvoiceSchedules.templateInvoiceId, id),
    ),
  });

  if (!existing) return c.json({ error: 'No recurring schedule found' }, 404);

  await db
    .update(schema.recurringInvoiceSchedules)
    .set({ enabled: false, updatedAt: new Date() })
    .where(eq(schema.recurringInvoiceSchedules.id, existing.id));

  return c.json({ disabled: true });
});
