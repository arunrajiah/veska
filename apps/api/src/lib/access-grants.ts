import { sql } from 'drizzle-orm';
import type { Context } from 'hono';
import { sharedDb } from '../shared.js';
import type { SessionContext } from '../middleware/session.js';
import { can, loadAccess } from './permissions.js';

type Row = Record<string, unknown>;
const rowsOf = (r: unknown): Row[] => (r as { rows?: Row[] }).rows ?? (r as Row[]) ?? [];
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/**
 * Nobody may hand out more access than they have. Returns the reason when the caller
 * tries to, otherwise null.
 */
export async function exceedsOwnAccess<V extends SessionContext>(
  c: Context<{ Variables: V }>,
  capabilities: readonly string[],
): Promise<string | null> {
  const session = c.get('session') as SessionContext['session'];
  const own = (await loadAccess(session.tenantId, session.userId)).capabilities;
  const extra = capabilities.filter((cap) => !can(own, cap));
  return extra.length ? `You cannot grant access you do not have: ${extra.join(', ')}` : null;
}

export async function tenantRole(tenantId: string, roleId: string): Promise<{ id: string; capabilities: string[] } | null> {
  if (!UUID.test(roleId)) return null;
  const row = rowsOf(await sharedDb.execute(sql`
    SELECT id, capabilities FROM "roles" WHERE id = ${roleId}::uuid AND "tenantId"::text = ${tenantId}
  `))[0];
  return row ? { id: String(row['id']), capabilities: (row['capabilities'] as string[]) ?? [] } : null;
}

/** True when removing this user's access would leave the tenant with nobody in charge. */
export async function isLastAdmin(tenantId: string, userId: string): Promise<boolean> {
  const admins = rowsOf(await sharedDb.execute(sql`
    SELECT DISTINCT u.id FROM "users" u
    JOIN "userRoles" ur ON ur."userId" = u.id
    JOIN "roles" r ON r.id = ur."roleId"
    WHERE u."tenantId" = ${tenantId} AND u."isActive" AND u.status = 'active' AND r.capabilities ? '*'
  `)).map((r) => String(r['id']));
  return admins.length === 1 && admins[0] === userId;
}
