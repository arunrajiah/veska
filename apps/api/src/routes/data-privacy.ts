import { Hono } from 'hono';
import { sql } from 'drizzle-orm';
import { sharedDb } from '../shared.js';
import { requirePermission } from '../middleware/rbac.js';
import type { TenantContext } from '../middleware/tenant-context.js';
import type { SessionContext } from '../middleware/session.js';
import { closeUserSessions } from '../lib/accounts.js';
import { isLastAdmin } from '../lib/access-grants.js';

export const dataPrivacyRouter = new Hono<{ Variables: TenantContext & SessionContext }>();

/** Credentials never belong in an export, at any depth (channel settings are nested). */
const SECRET_KEY = /secret|password|passwd|token|keyhash|apikey|webhookurl|credential/i;

function withoutSecrets(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withoutSecrets);
  if (value === null || typeof value !== 'object' || value instanceof Date) return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => !SECRET_KEY.test(key))
      .map(([key, v]) => [key, withoutSecrets(v)]),
  );
}

/** The signed-in person's email, recorded on every request. Never taken from the body. */
async function requesterEmail(tenantId: string, userId: string): Promise<string> {
  const result = await sharedDb.execute(sql`
    SELECT email FROM "users" WHERE id::text = ${userId} AND "tenantId" = ${tenantId}
  `);
  return String((result.rows[0] as Record<string, unknown> | undefined)?.['email'] ?? userId);
}

// ── Helper: safe table query ───────────────────────────────────
// Table name is from our own controlled constant list — interpolated via sql.raw for the identifier only.
async function safeQuery(
  db: typeof sharedDb,
  tableName: string,
  tenantId: string,
): Promise<unknown[]> {
  try {
    // Build query: table name is from a hardcoded list (safe), tenantId is parameterised
    const query = sql`SELECT * FROM ${sql.raw('"' + tableName + '"')} WHERE "tenantId" = ${tenantId}`;
    const result = await db.execute(query);
    return result.rows as unknown[];
  } catch {
    return [];
  }
}

// ── Data Export ────────────────────────────────────────────────

// POST /privacy/export-request
dataPrivacyRouter.post('/export-request', requirePermission('settings.manage'), async (c) => {
  const { tenantId } = c.get('tenantCtx');
  const body = await c.req.json<{ notes?: string }>();
  const requestedBy = await requesterEmail(tenantId, c.get('userId'));

  // Create the request record
  const insertResult = await sharedDb.execute(sql`
    INSERT INTO "dataRequests" ("tenantId", type, "requestedBy", status, notes)
    VALUES (${tenantId}, 'export', ${requestedBy}, 'pending', ${body.notes ?? null})
    RETURNING id
  `);
  const requestId = (insertResult.rows[0] as Record<string, unknown>)['id'] as string;

  // Collect all tenant data inline
  const EXPORT_TABLES = [
    'users',
    'roles',
    'apiKeys',
    'webhookEndpoints',
    'notificationChannels',
    'savedReports',
    'crmContacts',
    'crmDeals',
    'assets',
    'budgets',
    'timeEntries',
    'documentTemplates',
  ];

  // entityRecords first
  let entityRecords: unknown[] = [];
  try {
    const er = await sharedDb.execute(sql`
      SELECT * FROM "entityRecords" WHERE "tenantId" = ${tenantId}
    `);
    entityRecords = er.rows as unknown[];
  } catch {
    entityRecords = [];
  }

  // Query each table
  const tableData: Record<string, unknown[]> = {};
  await Promise.all(
    EXPORT_TABLES.map(async (table) => {
      tableData[table] = await safeQuery(sharedDb, table, tenantId);
    }),
  );

  const exportBundle = {
    exportedAt: new Date().toISOString(),
    tenantId,
    data: withoutSecrets({
      entityRecords,
      ...tableData,
    }),
  };

  const exportBase64 = Buffer.from(JSON.stringify(exportBundle)).toString('base64');

  // Update request to completed
  await sharedDb.execute(sql`
    UPDATE "dataRequests"
    SET status = 'completed',
        "exportUrl" = ${exportBase64},
        "completedAt" = now(),
        "updatedAt" = now()
    WHERE id = ${requestId}
  `);

  return c.json({
    requestId,
    status: 'completed',
    exportData: exportBase64,
  });
});

// GET /privacy/export-requests
dataPrivacyRouter.get('/export-requests', async (c) => {
  const { tenantId } = c.get('tenantCtx');

  const result = await sharedDb.execute(sql`
    SELECT id, type, "requestedBy", status, notes, "completedAt", "createdAt",
           ("exportUrl" IS NOT NULL) AS "hasExport"
    FROM "dataRequests"
    WHERE "tenantId" = ${tenantId}
    ORDER BY "createdAt" DESC
  `);

  return c.json({ requests: result.rows });
});

// GET /privacy/export-requests/:id/download — the export itself, for whoever may create one
dataPrivacyRouter.get('/export-requests/:id/download', requirePermission('settings.manage'), async (c) => {
  const { tenantId } = c.get('tenantCtx');
  const result = await sharedDb.execute(sql`
    SELECT "exportUrl" FROM "dataRequests"
    WHERE id = ${c.req.param('id')} AND "tenantId" = ${tenantId} AND type = 'export'
  `);
  const stored = (result.rows[0] as { exportUrl: string | null } | undefined)?.exportUrl;
  if (!stored) return c.json({ error: 'Export not found' }, 404);
  // Exports made before secrets were left out are cleaned here.
  return c.json(withoutSecrets(JSON.parse(Buffer.from(stored, 'base64').toString('utf8'))));
});

// ── Right to Erasure ───────────────────────────────────────────

// POST /privacy/erasure-request
dataPrivacyRouter.post('/erasure-request', async (c) => {
  const { tenantId } = c.get('tenantCtx');
  const body = await c.req.json<{ targetUserId: string; notes?: string }>();

  if (!body.targetUserId) {
    return c.json({ error: 'targetUserId is required' }, 400);
  }
  if (body.targetUserId === c.get('userId')) {
    return c.json({ error: 'You cannot erase your own account' }, 409);
  }
  const target = await sharedDb.execute(sql`
    SELECT id FROM "users" WHERE id::text = ${body.targetUserId} AND "tenantId" = ${tenantId}
  `);
  if (!target.rows.length) return c.json({ error: 'User not found' }, 404);
  if (await isLastAdmin(tenantId, body.targetUserId)) {
    return c.json({ error: 'This is the only admin. Make someone else an admin first.' }, 409);
  }
  const requestedBy = await requesterEmail(tenantId, c.get('userId'));

  // Create the erasure request
  const insertResult = await sharedDb.execute(sql`
    INSERT INTO "dataRequests" ("tenantId", type, "requestedBy", status, notes)
    VALUES (${tenantId}, 'erasure', ${requestedBy}, 'processing', ${body.notes ?? null})
    RETURNING id
  `);
  const requestId = (insertResult.rows[0] as Record<string, unknown>)['id'] as string;

  const targetUserId = body.targetUserId;

  // 1. Anonymize user
  await sharedDb.execute(sql`
    UPDATE "users"
    SET email = ${'deleted-' + targetUserId + '@deleted.veska'},
        name  = 'Deleted User',
        "avatarUrl" = NULL,
        "passwordHash" = NULL,
        "isActive" = false,
        status = 'deactivated',
        "updatedAt" = now()
    WHERE id = ${targetUserId}
      AND "tenantId" = ${tenantId}
  `);

  // 2. Sign them out everywhere
  await closeUserSessions(tenantId, targetUserId);

  // 3. Delete their two-factor secret
  await sharedDb.execute(sql`
    DELETE FROM "mfaSecrets"
    WHERE "userId" = ${targetUserId} AND "tenantId" = ${tenantId}
  `);

  // 4. Add consent-revocation entries for all purposes
  const purposes = ['marketing', 'analytics', 'functional', 'ai-training'];
  await Promise.all(
    purposes.map((purpose) =>
      sharedDb.execute(sql`
        INSERT INTO "consentLog" ("tenantId", "userId", purpose, granted)
        VALUES (${tenantId}, ${targetUserId}, ${purpose}, false)
      `),
    ),
  );

  // 5. Anonymize entityRecords created by targetUserId
  await sharedDb.execute(sql`
    UPDATE "entityRecords"
    SET data = jsonb_set(data, '{_anonymized}', 'true')
    WHERE "tenantId" = ${tenantId}
      AND data->>'createdBy' = ${targetUserId}
  `);

  // 6. Mark request completed
  await sharedDb.execute(sql`
    UPDATE "dataRequests"
    SET status = 'completed',
        "completedAt" = now(),
        "updatedAt" = now()
    WHERE id = ${requestId}
  `);

  return c.json({
    requestId,
    status: 'completed',
    anonymizedUserId: targetUserId,
  });
});

// ── Consent Management ─────────────────────────────────────────

// GET /privacy/consent/summary — must be registered before GET /privacy/consent
dataPrivacyRouter.get('/consent/summary', async (c) => {
  const { tenantId } = c.get('tenantCtx');

  const result = await sharedDb.execute(sql`
    SELECT DISTINCT ON ("userId", purpose)
      "userId",
      purpose,
      granted,
      "createdAt"
    FROM "consentLog"
    WHERE "tenantId" = ${tenantId}
    ORDER BY "userId", purpose, "createdAt" DESC
  `);

  return c.json({ summary: result.rows });
});

// GET /privacy/consent
dataPrivacyRouter.get('/consent', async (c) => {
  const { tenantId } = c.get('tenantCtx');
  const userId = c.req.query('userId');

  const userClause = userId ? sql` AND "userId" = ${userId}` : sql``;

  const result = await sharedDb.execute(sql`
    SELECT * FROM "consentLog"
    WHERE "tenantId" = ${tenantId}
    ${userClause}
    ORDER BY "createdAt" DESC
  `);

  return c.json({ consent: result.rows });
});

// POST /privacy/consent
dataPrivacyRouter.post('/consent', async (c) => {
  const { tenantId } = c.get('tenantCtx');
  const body = await c.req.json<{
    userId: string;
    purpose: string;
    granted: boolean;
    ipAddress?: string;
    userAgent?: string;
  }>();

  if (!body.userId || !body.purpose || body.granted === undefined) {
    return c.json({ error: 'userId, purpose, and granted are required' }, 400);
  }

  const result = await sharedDb.execute(sql`
    INSERT INTO "consentLog" ("tenantId", "userId", purpose, granted, "ipAddress", "userAgent")
    VALUES (
      ${tenantId},
      ${body.userId},
      ${body.purpose},
      ${body.granted},
      ${body.ipAddress ?? null},
      ${body.userAgent ?? null}
    )
    RETURNING *
  `);

  return c.json({ entry: result.rows[0] }, 201);
});

// ── Retention Policies ─────────────────────────────────────────

// GET /privacy/retention
dataPrivacyRouter.get('/retention', async (c) => {
  const { tenantId } = c.get('tenantCtx');

  const result = await sharedDb.execute(sql`
    SELECT * FROM "retentionPolicies"
    WHERE "tenantId" = ${tenantId}
    ORDER BY "entityType"
  `);

  return c.json({ policies: result.rows });
});

// POST /privacy/retention/enforce — registered before POST /privacy/retention
dataPrivacyRouter.post('/retention/enforce', async (c) => {
  const { tenantId } = c.get('tenantCtx');

  const policiesResult = await sharedDb.execute(sql`
    SELECT * FROM "retentionPolicies"
    WHERE "tenantId" = ${tenantId}
      AND "autoDelete" = true
  `);

  const deleted: Record<string, number> = {};

  for (const row of policiesResult.rows as Array<{
    entityType: string;
    retainDays: number;
  }>) {
    try {
      const deleteResult = await sharedDb.execute(sql`
        WITH deleted AS (
          DELETE FROM "entityRecords"
          WHERE "tenantId" = ${tenantId}
            AND "entityType" = ${row.entityType}
            AND "createdAt" < now() - (${String(row.retainDays)} || ' days')::interval
          RETURNING id
        )
        SELECT COUNT(*)::int AS count FROM deleted
      `);
      const count = (deleteResult.rows[0] as Record<string, unknown>)['count'] as number;
      deleted[row.entityType] = count;
    } catch {
      deleted[row.entityType] = 0;
    }
  }

  return c.json({ deleted });
});

// POST /privacy/retention
dataPrivacyRouter.post('/retention', async (c) => {
  const { tenantId } = c.get('tenantCtx');
  const body = await c.req.json<{
    entityType: string;
    retainDays?: number;
    autoDelete?: boolean;
  }>();

  if (!body.entityType) {
    return c.json({ error: 'entityType is required' }, 400);
  }

  const result = await sharedDb.execute(sql`
    INSERT INTO "retentionPolicies" ("tenantId", "entityType", "retainDays", "autoDelete")
    VALUES (
      ${tenantId},
      ${body.entityType},
      ${body.retainDays ?? 365},
      ${body.autoDelete ?? false}
    )
    ON CONFLICT ("tenantId", "entityType")
    DO UPDATE SET
      "retainDays" = EXCLUDED."retainDays",
      "autoDelete" = EXCLUDED."autoDelete",
      "updatedAt"  = now()
    RETURNING *
  `);

  return c.json({ policy: result.rows[0] }, 201);
});

// DELETE /privacy/retention/:entityType
dataPrivacyRouter.delete('/retention/:entityType', async (c) => {
  const { tenantId } = c.get('tenantCtx');
  const entityType = c.req.param('entityType');

  await sharedDb.execute(sql`
    DELETE FROM "retentionPolicies"
    WHERE "tenantId" = ${tenantId}
      AND "entityType" = ${entityType}
  `);

  return c.json({ deleted: entityType });
});
