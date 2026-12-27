import type { Context, MiddlewareHandler, Next } from 'hono';
import type { SessionContext } from './session.js';
import { requiredPermission, userCan } from '../lib/permissions.js';

async function check(c: Context<{ Variables: SessionContext }>, permission: string): Promise<Response | null> {
  const session = c.get('session');
  if (!session) return c.json({ error: 'Unauthorized' }, 401);
  let allowed = false;
  try {
    allowed = await userCan(session.tenantId, session.userId, permission);
  } catch (err) {
    // Fail closed: a permission lookup that errors is not a permission.
    console.error('[rbac] permission lookup failed:', err);
  }
  return allowed ? null : c.json({ error: 'Insufficient permissions', required: permission }, 403);
}

/** Checks that the signed-in user holds `permission` in their tenant. */
export function requirePermission(permission: string) {
  return async (c: Context<{ Variables: SessionContext }>, next: Next) => {
    const denied = await check(c, permission);
    if (denied) return denied;
    await next();
  };
}

/** Applies ROUTE_POLICY to every API request. */
export const enforceRoutePolicy: MiddlewareHandler<{ Variables: SessionContext }> = async (c, next) => {
  const permission = requiredPermission(c.req.method, c.req.path);
  if (permission) {
    const denied = await check(c, permission);
    if (denied) return denied;
  }
  await next();
};
