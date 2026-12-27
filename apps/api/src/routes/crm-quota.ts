// Sales quotas and attainment (/api/v1/crm-quota).

import { Hono } from 'hono';
import { sql } from 'drizzle-orm';
import { sharedDb } from '../shared.js';
import type { TenantContext } from '../middleware/tenant-context.js';
import { handleRouteError } from '../lib/api-error.js';
import { loadAttainment, PERIOD_RE, TEAM } from '../lib/quotas.js';

export const crmQuotaRouter = new Hono<{ Variables: TenantContext }>();

type Row = Record<string, unknown>;
const rowsOf = (r: unknown): Row[] => ((r as { rows?: Row[] }).rows ?? (r as Row[])) ?? [];

crmQuotaRouter.get('/attainment', async (c) => {
  try {
    const { tenantId } = c.get('tenantCtx');
    const period = c.req.query('period') ?? new Date().toISOString().slice(0, 7);
    if (!PERIOD_RE.test(period)) return c.json({ error: 'period must look like 2026-01 or 2026-Q1' }, 400);
    const [rows, users] = await Promise.all([
      loadAttainment(tenantId, period),
      sharedDb.execute(sql`SELECT id::text AS id, name FROM users WHERE "tenantId" = ${tenantId}`),
    ]);
    const names = new Map(rowsOf(users).map((u) => [String(u['id']), String(u['name'])]));
    return c.json({ period, rows: rows.map((r) => ({ ...r, name: r.ownerId === TEAM ? 'Whole team' : (names.get(r.ownerId) ?? r.ownerId) })) });
  } catch (err) {
    return handleRouteError(c, err, 'GET /crm-quota/attainment');
  }
});

// Set a target; a target of 0 removes it.
crmQuotaRouter.put('/', async (c) => {
  try {
    const { tenantId } = c.get('tenantCtx');
    const b = await c.req.json<Row>().catch((): Row => ({}));
    const ownerId = typeof b['ownerId'] === 'string' && b['ownerId'].trim() ? b['ownerId'].trim() : TEAM;
    const period = String(b['period'] ?? '');
    const target = b['target'];
    const currency = String(b['currency'] ?? 'USD');
    if (!PERIOD_RE.test(period)) return c.json({ error: 'period must look like 2026-01 or 2026-Q1' }, 400);
    if (typeof target !== 'number' || !Number.isFinite(target) || target < 0 || target >= 1e14) return c.json({ error: 'target must be a positive number' }, 400);
    if (!/^[A-Z]{3}$/.test(currency)) return c.json({ error: 'currency must be a 3-letter code' }, 400);
    if (ownerId !== TEAM && !rowsOf(await sharedDb.execute(sql`SELECT id FROM users WHERE "tenantId" = ${tenantId} AND id::text = ${ownerId}`)).length) {
      return c.json({ error: 'User not found' }, 404);
    }
    if (target === 0) {
      await sharedDb.execute(sql`DELETE FROM "crmQuotas" WHERE "tenantId" = ${tenantId} AND "ownerId" = ${ownerId} AND period = ${period}`);
      return c.json({ ok: true, removed: true });
    }
    await sharedDb.execute(sql`
      INSERT INTO "crmQuotas" ("tenantId", "ownerId", period, target, currency) VALUES (${tenantId}, ${ownerId}, ${period}, ${target}, ${currency})
      ON CONFLICT ("tenantId", "ownerId", period) DO UPDATE SET target = EXCLUDED.target, currency = EXCLUDED.currency, "updatedAt" = now()
    `);
    return c.json({ ok: true });
  } catch (err) {
    return handleRouteError(c, err, 'PUT /crm-quota');
  }
});
