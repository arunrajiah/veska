import { Hono } from 'hono';
import { zValidator } from '@hono/zod-validator';
import { z } from 'zod';
import { sql } from 'drizzle-orm';
import { sharedDb } from '../shared.js';
import type { TenantContext } from '../middleware/tenant-context.js';
import type { SessionContext } from '../middleware/session.js';
import { checkDecider, decideTrigger, personByAnyId, stepsOf } from '../lib/approvals.js';
import { dispatchWebhookEvent } from '../middleware/webhook-events.js';
import { sendApprovalDecisionEmail } from '../lib/notification-mailer.js';
import { userCan } from '../lib/permissions.js';
import { logAudit } from './audit.js';
import { computeDiff, redactDiff } from '../lib/diff.js';

export const approvalRequestsRouter = new Hono<{ Variables: TenantContext & SessionContext }>();

// ── Inbox (must be before /:id) ───────────────────────────────

approvalRequestsRouter.get('/inbox', async (c) => {
  const { db, tenantId } = c.get('tenantCtx');

  const result = await db.execute(sql`
    SELECT ar.*, ac."name" AS "chainName", ac."steps" AS "chainSteps"
    FROM "approvalRequests" ar
    JOIN "approvalChains" ac ON ac."id" = ar."chainId"
    WHERE ar."tenantId" = ${tenantId}
      AND ar."status" = 'pending'
    ORDER BY ar."createdAt" DESC
  `);

  const requests = result.rows ?? [];
  return c.json({ requests, count: requests.length });
});

// ── List ──────────────────────────────────────────────────────

approvalRequestsRouter.get('/', async (c) => {
  const { db, tenantId } = c.get('tenantCtx');
  const status = c.req.query('status');
  const entityType = c.req.query('entityType');

  let whereClause = sql`ar."tenantId" = ${tenantId}`;

  if (status) {
    whereClause = sql`${whereClause} AND ar."status" = ${status}`;
  }
  if (entityType) {
    whereClause = sql`${whereClause} AND ar."entityType" = ${entityType}`;
  }

  const result = await db.execute(sql`
    SELECT ar.*, ac."name" AS "chainName", (
      SELECT COALESCE(u."name", u."email") FROM "users" u
      WHERE u."tenantId"::text = ar."tenantId"::text AND ar."requestedBy"::text IN (u.id::text, u."identityId"::text) LIMIT 1
    ) AS "requestedByName"
    FROM "approvalRequests" ar
    JOIN "approvalChains" ac ON ac."id" = ar."chainId"
    WHERE ${whereClause}
    ORDER BY ar."createdAt" DESC
  `);

  return c.json({ requests: result.rows ?? [] });
});

// ── Create ────────────────────────────────────────────────────

const createSchema = z.object({
  tenantId: z.string().optional(),
  chainId: z.string().uuid(),
  entityType: z.string().min(1),
  entityId: z.string().min(1),
  entityTitle: z.string().optional(),
});

approvalRequestsRouter.post('/', zValidator('json', createSchema), async (c) => {
  const { db, tenantId, identityId } = c.get('tenantCtx');
  const body = c.req.valid('json');

  // Look up chain to get totalSteps
  const chainResult = await db.execute(sql`
    SELECT "steps" FROM "approvalChains"
    WHERE "id" = ${body.chainId}::uuid
      AND "tenantId" = ${tenantId}
  `);

  const chain = (chainResult.rows ?? [])[0];
  if (!chain) return c.json({ error: 'Approval chain not found' }, 404);

  const steps = Array.isArray(chain.steps) ? chain.steps : [];
  const totalSteps = steps.length || 1;

  const result = await db.execute(sql`
    INSERT INTO "approvalRequests" (
      "tenantId", "chainId", "entityType", "entityId",
      "entityTitle", "currentStep", "totalSteps", "status", "requestedBy"
    ) VALUES (
      ${tenantId},
      ${body.chainId}::uuid,
      ${body.entityType},
      ${body.entityId},
      ${body.entityTitle ?? null},
      1,
      ${totalSteps},
      'pending',
      ${identityId}
    )
    RETURNING *
  `);

  const request = (result.rows ?? [])[0];
  if (!request) return c.json({ error: 'Failed to create approval request' }, 500);
  return c.json(request, 201);
});

// Registered before /:id: Hono matches in declaration order, so a literal
// segment placed after /:id is swallowed by it and parsed as a UUID.
// ── GET /pending-count: everything waiting for a decision, both kinds ──

approvalRequestsRouter.get('/pending-count', async (c) => {
  const { tenantId, db } = c.get('tenantCtx');

  const result = (await db.execute(sql`
    SELECT (
      (SELECT COUNT(*) FROM "approvalTriggers" WHERE "tenantId"::text = ${tenantId} AND status = 'pending')
      + (SELECT COUNT(*) FROM "approvalRequests" WHERE "tenantId"::text = ${tenantId} AND status = 'pending')
    )::int AS count
  `)) as unknown as { rows: Array<{ count: number }> };

  const count = result.rows[0]?.count ?? 0;
  return c.json({ count });
});

// ── GET /triggers: approvals started by expenses, leave, invoices and purchase orders ──
// Pending ones by default; ?status=all (or one status) also returns decided ones.

async function loadTriggers(tenantId: string, filter: { id?: string; status?: string }) {
  const result = await sharedDb.execute(sql`
    SELECT t.*, er.data AS entity_data, ac."name" AS "chainName", ac."steps" AS "chainSteps",
      GREATEST(COALESCE(jsonb_array_length(ac."steps"), 0), 1) AS "totalSteps",
      COALESCE(u."name", u."email") AS "requestedByName",
      COALESCE(d."name", d."email") AS "decidedByName"
    FROM "approvalTriggers" t
    LEFT JOIN "entityRecords" er ON er.id = t."entityId" AND er."tenantId"::text = t."tenantId"::text
    LEFT JOIN "approvalChains" ac ON ac."id"::text = t."chainId"::text AND ac."tenantId"::text = t."tenantId"::text
    LEFT JOIN LATERAL (
      SELECT "name", "email" FROM "users"
      WHERE "tenantId"::text = t."tenantId"::text AND t."requestedBy" IN (id::text, "identityId"::text) LIMIT 1
    ) u ON true
    LEFT JOIN LATERAL (
      SELECT "name", "email" FROM "users"
      WHERE "tenantId"::text = t."tenantId"::text
        AND COALESCE(t."approvedBy"::text, t."rejectedBy"::text) IN (id::text, "identityId"::text) LIMIT 1
    ) d ON true
    WHERE t."tenantId" = ${tenantId}::uuid
      ${filter.id ? sql`AND t.id = ${filter.id}::uuid` : sql``}
      ${filter.status ? sql`AND t.status = ${filter.status}` : sql``}
    ORDER BY t."createdAt" DESC
    LIMIT 200
  `);
  return result.rows as Record<string, unknown>[];
}

approvalRequestsRouter.get('/triggers', async (c) => {
  const { tenantId } = c.get('tenantCtx');
  const status = c.req.query('status') ?? 'pending';
  const data = await loadTriggers(tenantId, status === 'all' ? {} : { status });
  return c.json({ data, total: data.length });
});

approvalRequestsRouter.get('/triggers/:id', async (c) => {
  const { tenantId } = c.get('tenantCtx');
  const id = c.req.param('id');
  if (!/^[0-9a-f-]{36}$/i.test(id)) return c.json({ error: 'Not found' }, 404);
  const [row] = await loadTriggers(tenantId, { id });
  return row ? c.json(row) : c.json({ error: 'Not found' }, 404);
});

// ── Get single with decisions ─────────────────────────────────

approvalRequestsRouter.get('/:id', async (c) => {
  const { db, tenantId } = c.get('tenantCtx');
  const id = c.req.param('id');

  const requestResult = await db.execute(sql`
    SELECT ar.*, ac."name" AS "chainName", ac."steps" AS "chainSteps"
    FROM "approvalRequests" ar
    JOIN "approvalChains" ac ON ac."id" = ar."chainId"
    WHERE ar."id" = ${id}::uuid
      AND ar."tenantId" = ${tenantId}
  `);

  const request = (requestResult.rows ?? [])[0];
  if (!request) return c.json({ error: 'Not found' }, 404);

  const decisionsResult = await db.execute(sql`
    SELECT * FROM "approvalDecisions"
    WHERE "requestId" = ${id}::uuid
    ORDER BY "step" ASC, "decidedAt" ASC
  `);

  return c.json({ ...request, decisions: decisionsResult.rows ?? [] });
});

// ── Approve ───────────────────────────────────────────────────

// Who decided comes from the session; older clients may still send a name, which is ignored.
const decisionSchema = z.object({
  comment: z.string().optional(),
});

approvalRequestsRouter.post('/:id/approve', zValidator('json', decisionSchema), async (c) => {
  const { db, tenantId, identityId } = c.get('tenantCtx');
  const id = c.req.param('id');
  const body = c.req.valid('json');

  // Fetch the current request
  const requestResult = await db.execute(sql`
    SELECT ar.*, ac."steps" AS "chainSteps" FROM "approvalRequests" ar
    JOIN "approvalChains" ac ON ac."id" = ar."chainId"
    WHERE ar."id" = ${id}::uuid
      AND ar."tenantId" = ${tenantId}
  `);

  const request = (requestResult.rows ?? [])[0];
  if (!request) return c.json({ error: 'Not found' }, 404);
  if (request.status !== 'pending') {
    return c.json({ error: `Request is already ${request.status}` }, 400);
  }
  const problem = await checkDecider({ tenantId, userId: c.get('userId'), identityId }, {
    entityType: String(request.entityType),
    requestedBy: (request.requestedBy as string | null) ?? null,
    step: stepsOf(request.chainSteps)[Number(request.currentStep) - 1],
  });
  if (problem) return c.json({ error: problem }, 403);
  const decidedByName = (await personByAnyId(tenantId, identityId))?.name ?? null;

  const currentStep = Number(request.currentStep);
  const totalSteps = Number(request.totalSteps);

  // Insert decision
  await db.execute(sql`
    INSERT INTO "approvalDecisions" (
      "requestId", "step", "approverId", "approverName", "decision", "comment"
    ) VALUES (
      ${id}::uuid,
      ${currentStep},
      ${identityId},
      ${decidedByName},
      'approved',
      ${body.comment ?? null}
    )
  `);

  let updatedRequest: Record<string, unknown>;

  if (currentStep < totalSteps) {
    // Advance to next step
    const result = await db.execute(sql`
      UPDATE "approvalRequests"
      SET "currentStep" = ${currentStep + 1}, "updatedAt" = now()
      WHERE "id" = ${id}::uuid
      RETURNING *
    `);
    updatedRequest = (result.rows ?? [])[0] as Record<string, unknown>;
  } else {
    // Final step — mark fully approved
    const result = await db.execute(sql`
      UPDATE "approvalRequests"
      SET "status" = 'approved', "updatedAt" = now()
      WHERE "id" = ${id}::uuid
      RETURNING *
    `);
    updatedRequest = (result.rows ?? [])[0] as Record<string, unknown>;
  }

  return c.json(updatedRequest);
});

// ── Reject ────────────────────────────────────────────────────

approvalRequestsRouter.post('/:id/reject', zValidator('json', decisionSchema), async (c) => {
  const { db, tenantId, identityId } = c.get('tenantCtx');
  const id = c.req.param('id');
  const body = c.req.valid('json');

  const requestResult = await db.execute(sql`
    SELECT ar.*, ac."steps" AS "chainSteps" FROM "approvalRequests" ar
    JOIN "approvalChains" ac ON ac."id" = ar."chainId"
    WHERE ar."id" = ${id}::uuid
      AND ar."tenantId" = ${tenantId}
  `);

  const request = (requestResult.rows ?? [])[0];
  if (!request) return c.json({ error: 'Not found' }, 404);
  if (request.status !== 'pending') {
    return c.json({ error: `Request is already ${request.status}` }, 400);
  }
  const problem = await checkDecider({ tenantId, userId: c.get('userId'), identityId }, {
    entityType: String(request.entityType),
    requestedBy: (request.requestedBy as string | null) ?? null,
    step: stepsOf(request.chainSteps)[Number(request.currentStep) - 1],
  });
  if (problem) return c.json({ error: problem }, 403);
  const decidedByName = (await personByAnyId(tenantId, identityId))?.name ?? null;

  // Insert decision
  await db.execute(sql`
    INSERT INTO "approvalDecisions" (
      "requestId", "step", "approverId", "approverName", "decision", "comment"
    ) VALUES (
      ${id}::uuid,
      ${Number(request.currentStep)},
      ${identityId},
      ${decidedByName},
      'rejected',
      ${body.comment ?? null}
    )
  `);

  // Mark request as rejected
  const result = await db.execute(sql`
    UPDATE "approvalRequests"
    SET "status" = 'rejected', "updatedAt" = now()
    WHERE "id" = ${id}::uuid
    RETURNING *
  `);

  return c.json((result.rows ?? [])[0]);
});

// ── Cancel ────────────────────────────────────────────────────

approvalRequestsRouter.post('/:id/cancel', async (c) => {
  const { db, tenantId, identityId } = c.get('tenantCtx');
  const id = c.req.param('id');
  const isAdmin = await userCan(tenantId, c.get('userId'), 'settings:write');

  const result = await db.execute(sql`
    UPDATE "approvalRequests"
    SET "status" = 'cancelled', "updatedAt" = now()
    WHERE "id" = ${id}::uuid
      AND "tenantId" = ${tenantId}
      AND "status" = 'pending'
      AND (${isAdmin}::boolean OR "requestedBy" IN (${identityId}, ${c.get('userId')}))
    RETURNING *
  `);

  const request = (result.rows ?? [])[0];
  if (!request) return c.json({ error: 'Not found' }, 404);
  return c.json(request);
});

// ── PATCH /triggers/:id/decide — approve or reject a trigger ──

approvalRequestsRouter.patch(
  '/triggers/:id/decide',
  zValidator(
    'json',
    z.object({
      decision: z.enum(['approved', 'rejected']),
      reason: z.string().optional(),
    }),
  ),
  async (c) => {
    const { tenantId, db, identityId } = c.get('tenantCtx');
    const triggerId = c.req.param('id');
    const body = c.req.valid('json');
    const outcome = await decideTrigger(
      { tenantId, userId: c.get('userId'), identityId }, triggerId, body.decision, body.reason,
    );
    if (!outcome.ok) return c.json({ error: outcome.error }, outcome.status);
    if (!outcome.finished) return c.json({ success: true, triggerId, decision: body.decision, finished: false });

    void logAudit(sharedDb, {
      tenantId,
      actorId: identityId,
      actorType: 'user',
      action: 'update',
      entityType: outcome.entityType,
      entityId: outcome.entityId,
      before: outcome.before,
      after: outcome.after,
      diff: redactDiff(computeDiff(outcome.before, outcome.after)),
    });

    void personByAnyId(tenantId, outcome.requestedBy)
      .then(async (person) => {
        if (!person) return;
        await sendApprovalDecisionEmail({
          to: person.email,
          recipientName: person.name || 'there',
          entityType: outcome.entityType,
          entityRef: String(outcome.before['number'] ?? outcome.before['title'] ?? outcome.before['description'] ?? outcome.entityId),
          decision: body.decision,
          reason: body.reason,
          dashboardUrl: `${process.env['ADMIN_BASE_URL'] ?? 'http://localhost:3000'}/dashboard`,
        });
      })
      .catch((err) => console.error('[approval-requests] decision email failed:', err));

    const webhookEvent = body.decision === 'approved' ? 'approval.approved' : 'approval.rejected';
    dispatchWebhookEvent({
      tenantId,
      db,
      event: webhookEvent,
      resourceId: triggerId,
      data: {
        triggerId,
        tenantId,
        decision: body.decision,
        reason: body.reason,
        decidedBy: identityId,
      },
    });

    return c.json({ success: true });
  },
);
