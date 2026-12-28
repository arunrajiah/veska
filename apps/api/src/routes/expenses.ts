import { Hono, type Context } from 'hono';
import { zValidator } from '@hono/zod-validator';
import { z } from 'zod';
import { eq, and, isNull, sql } from 'drizzle-orm';
import { schema, ApprovalService } from '@veska/core';
import { sharedDb } from '../shared.js';
import type { TenantContext } from '../middleware/tenant-context.js';
import { dispatchWebhookEvent } from '../middleware/webhook-events.js';
import type { SessionContext } from '../middleware/session.js';
import { checkDecider, decideTrigger, pendingTriggerFor } from '../lib/approvals.js';
import { userCan } from '../lib/permissions.js';
import { logAudit } from './audit.js';
import { computeDiff, redactDiff } from '../lib/diff.js';

type Vars = { Variables: TenantContext & SessionContext };
type Row = Record<string, unknown>;

export const expensesRouter = new Hono<Vars>();

const receiptUrl = z.string().regex(/^https?:\/\//, 'The receipt link must start with http:// or https://');

const DECISIONS = new Set(['approved', 'rejected', 'paid']);

/** Finance may work on any claim. Everyone else only on their own, and only until it is decided. */
async function editProblem(c: Context<Vars>, expense: { createdBy?: unknown; data: unknown }): Promise<string | null> {
  const { tenantId, identityId } = c.get('tenantCtx');
  if (await userCan(tenantId, c.get('userId'), 'invoices:write')) return null;
  if (expense.createdBy !== identityId) return 'You can only change your own expenses';
  return DECISIONS.has(String((expense.data as Row)['status'])) ? 'This expense has already been decided' : null;
}

/** Approve, reject or mark a claim as paid, following its approval chain when it has one. */
async function decideExpense(
  c: Context<Vars>,
  expense: { id: string; createdBy?: unknown; data: unknown },
  status: string,
  reason?: string,
): Promise<string | null> {
  const { tenantId, identityId } = c.get('tenantCtx');
  const who = { tenantId, userId: c.get('userId'), identityId };
  if (status !== 'paid') {
    const triggerId = await pendingTriggerFor(tenantId, expense.id);
    if (triggerId) {
      const outcome = await decideTrigger(who, triggerId, status as 'approved' | 'rejected', reason);
      if (!outcome.ok) return outcome.error;
      return outcome.finished ? null : 'Your approval is recorded. The next approver still has to decide.';
    }
  }
  return checkDecider(who, { entityType: 'Expense', requestedBy: (expense.createdBy as string | null) ?? null });
}

// ── Summary (must be before /:id to avoid route conflict) ────

expensesRouter.get('/summary', async (c) => {
  const { db, tenantId } = c.get('tenantCtx');

  const records = await db.query.entityRecords.findMany({
    where: and(
      eq(schema.entityRecords.tenantId, tenantId),
      eq(schema.entityRecords.entityType, 'Expense'),
      isNull(schema.entityRecords.deletedAt),
    ),
  });

  let totalSubmitted = 0;
  let totalApproved = 0;
  let totalPaid = 0;
  let pendingCount = 0;

  const categoryMap = new Map<string, { count: number; total: number }>();

  for (const record of records) {
    const d = record.data as Record<string, unknown>;
    const status = String(d['status'] ?? '');
    const amount = Number(d['amount'] ?? 0);
    const category = String(d['category'] ?? 'other');

    if (status === 'submitted') {
      totalSubmitted += amount;
      pendingCount++;
    } else if (status === 'approved') {
      totalApproved += amount;
    } else if (status === 'paid') {
      totalPaid += amount;
    }

    const existing = categoryMap.get(category) ?? { count: 0, total: 0 };
    categoryMap.set(category, { count: existing.count + 1, total: existing.total + amount });
  }

  const byCategory = Array.from(categoryMap.entries()).map(([category, { count, total }]) => ({
    category,
    count,
    total,
  }));

  return c.json({ totalSubmitted, totalApproved, totalPaid, byCategory, pendingCount });
});

// ── List ─────────────────────────────────────────────────────

expensesRouter.get('/', async (c) => {
  const { db, tenantId } = c.get('tenantCtx');
  const status = c.req.query('status');
  const employeeId = c.req.query('employeeId');
  const category = c.req.query('category');

  const conditions = [
    eq(schema.entityRecords.tenantId, tenantId),
    eq(schema.entityRecords.entityType, 'Expense'),
    isNull(schema.entityRecords.deletedAt),
  ];

  if (status) {
    conditions.push(sql`${schema.entityRecords.data}->>'status' = ${status}`);
  }
  if (employeeId) {
    conditions.push(sql`${schema.entityRecords.data}->>'employee_id' = ${employeeId}`);
  }
  if (category) {
    conditions.push(sql`${schema.entityRecords.data}->>'category' = ${category}`);
  }

  const records = await db.query.entityRecords.findMany({
    where: and(...conditions),
    orderBy: (t, { desc }) => [desc(t.createdAt)],
  });

  return c.json(records);
});

// ── Get by ID ────────────────────────────────────────────────

expensesRouter.get('/:id', async (c) => {
  const { db, tenantId } = c.get('tenantCtx');
  const record = await db.query.entityRecords.findFirst({
    where: and(
      eq(schema.entityRecords.id, c.req.param('id')),
      eq(schema.entityRecords.tenantId, tenantId),
      eq(schema.entityRecords.entityType, 'Expense'),
      isNull(schema.entityRecords.deletedAt),
    ),
  });
  if (!record) return c.json({ error: 'Not found' }, 404);
  return c.json(record);
});

// ── Create ───────────────────────────────────────────────────

expensesRouter.post(
  '/',
  zValidator(
    'json',
    z.object({
      employee_id: z.string().optional(),
      employee_name: z.string().optional(),
      category: z
        .enum(['travel', 'meals', 'equipment', 'software', 'office', 'other'])
        .default('other'),
      amount: z.number().positive(),
      currency: z.string().default('USD'),
      date: z.string(),
      description: z.string().min(1),
      notes: z.string().optional(),
      receipt_url: receiptUrl.optional(),
      status: z
        .enum(['draft', 'submitted', 'approved', 'rejected', 'paid'])
        .optional()
        .default('draft'),
    }),
  ),
  async (c) => {
    const { db, tenantId, identityId } = c.get('tenantCtx');
    const body = c.req.valid('json');
    if (DECISIONS.has(body.status) && !(await userCan(tenantId, c.get('userId'), 'invoices:write'))) {
      return c.json({ error: 'Only finance can record an expense as decided' }, 403);
    }
    const data = { ...body, status: body.status ?? 'draft' };

    const [record] = await db
      .insert(schema.entityRecords)
      .values({ tenantId, entityType: 'Expense', data, createdBy: identityId })
      .returning();

    if (!record) return c.json({ error: 'Failed to create expense' }, 500);

    dispatchWebhookEvent({
      tenantId,
      db,
      event: 'expense.created',
      resourceId: record.id,
      data: { id: record.id, tenantId, status: data.status, amount: body.amount },
    });

    // Trigger approval flow if submitted
    if (data.status === 'submitted') {
      await new ApprovalService(db)
        .trigger({
          tenantId,
          entityType: 'Expense',
          entityId: record.id,
          requestedBy: identityId,
          amount: body.amount,
          metadata: { description: body.description, amount: body.amount },
        })
        .catch((err) => console.error('[approval] trigger failed:', err));
    }

    return c.json(record, 201);
  },
);

// ── Bulk Operations ──────────────────────────────────────────

expensesRouter.post(
  '/bulk',
  zValidator(
    'json',
    z.object({
      ids: z.array(z.string()).min(1),
      action: z.enum(['approve', 'reject', 'delete']),
    }),
  ),
  async (c) => {
    const { db, tenantId } = c.get('tenantCtx');
    const { ids, action } = c.req.valid('json');

    let processed = 0;
    const failed: { id: string; error: string }[] = [];

    for (const id of ids) {
      try {
        const expense = await db.query.entityRecords.findFirst({
          where: and(
            eq(schema.entityRecords.tenantId, tenantId),
            eq(schema.entityRecords.entityType, 'Expense'),
            eq(schema.entityRecords.id, id),
            isNull(schema.entityRecords.deletedAt),
          ),
        });

        if (!expense) {
          failed.push({ id, error: 'Expense not found' });
          continue;
        }

        const existing = expense.data as Record<string, unknown>;
        const problem = action === 'delete'
          ? await editProblem(c, expense)
          : await decideExpense(c, expense, action === 'approve' ? 'approved' : 'rejected');
        if (problem) {
          failed.push({ id, error: problem });
          continue;
        }

        if (action === 'approve') {
          await db
            .update(schema.entityRecords)
            .set({ data: { ...existing, status: 'approved' }, updatedAt: new Date() })
            .where(eq(schema.entityRecords.id, id));
        } else if (action === 'reject') {
          await db
            .update(schema.entityRecords)
            .set({ data: { ...existing, status: 'rejected' }, updatedAt: new Date() })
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

// ── Submit ───────────────────────────────────────────────────

expensesRouter.patch('/:id/submit', async (c) => {
  const id = c.req.param('id');
  const { db, tenantId, identityId } = c.get('tenantCtx');

  const expense = await db.query.entityRecords.findFirst({
    where: and(
      eq(schema.entityRecords.tenantId, tenantId),
      eq(schema.entityRecords.entityType, 'Expense'),
      eq(schema.entityRecords.id, id),
      isNull(schema.entityRecords.deletedAt),
    ),
  });

  if (!expense) return c.json({ error: 'Expense not found' }, 404);
  const problem = await editProblem(c, expense);
  if (problem) return c.json({ error: problem }, 403);

  const existing = expense.data as Record<string, unknown>;
  if (await pendingTriggerFor(tenantId, id)) return c.json({ error: 'This expense is already waiting for approval' }, 409);
  const updated: Record<string, unknown> = { ...existing, status: 'submitted' };

  const [result] = await db
    .update(schema.entityRecords)
    .set({ data: updated, updatedAt: new Date() })
    .where(eq(schema.entityRecords.id, id))
    .returning();

  const submitDiff = redactDiff(computeDiff(existing, updated));
  void logAudit(sharedDb, {
    tenantId,
    actorId: identityId,
    actorType: 'user',
    action: 'update',
    entityType: 'Expense',
    entityId: id,
    before: existing,
    after: updated,
    diff: submitDiff,
  });

  // Trigger approval flow
  await new ApprovalService(db)
    .trigger({
      tenantId,
      entityType: 'Expense',
      entityId: id,
      requestedBy: identityId,
      amount: Number(existing['amount'] ?? 0),
      metadata: { description: existing['description'], amount: existing['amount'] },
    })
    .catch((err) => console.error('[approval] trigger failed:', err));

  dispatchWebhookEvent({
    tenantId,
    db,
    event: 'expense.submitted',
    resourceId: id,
    data: { id, tenantId, status: 'submitted', amount: existing['amount'] },
  });

  return c.json(result);
});

// ── Update / status transitions ──────────────────────────────

expensesRouter.patch(
  '/:id',
  zValidator(
    'json',
    z.object({
      status: z.enum(['draft', 'submitted', 'approved', 'rejected', 'paid']).optional(),
      notes: z.string().optional(),
      employee_id: z.string().optional(),
      employee_name: z.string().optional(),
      category: z.enum(['travel', 'meals', 'equipment', 'software', 'office', 'other']).optional(),
      amount: z.number().positive().optional(),
      currency: z.string().optional(),
      date: z.string().optional(),
      description: z.string().optional(),
      receipt_url: receiptUrl.optional(),
    }),
  ),
  async (c) => {
    const id = c.req.param('id');
    const { db, tenantId, identityId } = c.get('tenantCtx');
    const body = c.req.valid('json');

    const expense = await db.query.entityRecords.findFirst({
      where: and(
        eq(schema.entityRecords.tenantId, tenantId),
        eq(schema.entityRecords.entityType, 'Expense'),
        eq(schema.entityRecords.id, id),
        isNull(schema.entityRecords.deletedAt),
      ),
    });

    if (!expense) return c.json({ error: 'Expense not found' }, 404);

    const existing = expense.data as Record<string, unknown>;
    const deciding = body.status !== undefined && DECISIONS.has(body.status) && body.status !== existing['status'];
    const problem = deciding ? await decideExpense(c, expense, body.status!, body.notes) : await editProblem(c, expense);
    if (problem) return c.json({ error: problem }, 403);
    const updated: Record<string, unknown> = { ...existing, ...body };

    // Store reviewer notes only when approving or rejecting
    if (body.status === 'approved' || body.status === 'rejected') {
      if (body.notes !== undefined) {
        updated['notes'] = body.notes;
      }
    }

    const [result] = await db
      .update(schema.entityRecords)
      .set({ data: updated, updatedAt: new Date() })
      .where(eq(schema.entityRecords.id, id))
      .returning();

    const patchDiff = redactDiff(computeDiff(existing, updated));
    void logAudit(sharedDb, {
      tenantId,
      actorId: identityId,
      actorType: 'user',
      action: 'update',
      entityType: 'Expense',
      entityId: id,
      before: existing,
      after: updated,
      diff: patchDiff,
    });

    return c.json(result);
  },
);
