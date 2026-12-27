import type { MiddlewareHandler } from 'hono';
import { eq } from 'drizzle-orm';
import { schema, withTenantTransaction } from '@veska/core';
import { sharedDb, sharedAppDb } from '../shared.js';
import type { SessionContext } from './session.js';
import { ensureUserIdentity } from '../lib/accounts.js';

export interface TenantContext {
  tenantCtx: {
    tenantId: string;
    identityId: string;
    db: typeof sharedDb;
  };
}

export const tenantContext: MiddlewareHandler<{
  Variables: TenantContext & SessionContext;
}> = async (c, next) => {
  const session = c.get('session');
  if (!session) {
    return c.json({ error: 'Unauthorized' }, 401);
  }
  // Tenant and identity both come from the session. The X-Veska-Identity-Id header that
  // clients still send is ignored: trusting it let any user act as any other.
  const tenantId = session.tenantId;
  const headerTenantId = c.req.header('X-Veska-Tenant-Id');
  if (headerTenantId && headerTenantId !== tenantId) {
    return c.json({ error: 'Tenant mismatch' }, 403);
  }
  const identityId = session.identityId ?? (await ensureUserIdentity(tenantId, session.userId));

  const tenant = await sharedDb.query.tenants.findFirst({
    where: eq(schema.tenants.id, tenantId),
  });

  if (!tenant) {
    return c.json({ error: 'Tenant not found' }, 404);
  }

  // SSE holds its response open for the client's lifetime; wrapping it in a
  // transaction would pin a pooled connection per viewer. It only reads the tenant id
  // from context, so it keeps the shared handle.
  // Agent chat waits on an LLM and calls back into this API, so it must not hold one either.
  if (c.req.path.includes('/sse/') || c.req.path.endsWith('/config/propose') || /\/ai\/conversations\/[^/]+\/chat$/.test(c.req.path)) {
    c.set('tenantCtx', { tenantId, identityId, db: sharedDb });
    await next();
    return;
  }

  // Every other request runs inside a transaction with app.tenant_id set, so the RLS
  // policies constrain each query to this tenant at the database level.
  await withTenantTransaction(sharedAppDb, tenantId, async (scopedDb) => {
    c.set('tenantCtx', { tenantId, identityId, db: scopedDb });
    await next();
  });
};
