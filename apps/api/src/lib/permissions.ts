import { sql } from 'drizzle-orm';
import { sharedDb } from '../shared.js';

type Row = Record<string, unknown>;
const rowsOf = (r: unknown): Row[] => (r as { rows?: Row[] }).rows ?? (r as Row[]) ?? [];

/** Older roles used "entity.action"; these map onto the module names routes are guarded by. */
const ENTITY_MODULE: Record<string, string> = {
  lead: 'crm', contact: 'crm', company: 'crm', deal: 'crm', activity: 'crm',
  ticket: 'support', conversation: 'support', kb_article: 'support',
  invoice: 'invoices', bill: 'invoices', payment: 'invoices', ledger: 'invoices',
};

function normalise(cap: string): { module: string; action: string } {
  const [rawModule = '', rawAction = '*'] = cap.trim().split(/[:.]/);
  const module = ENTITY_MODULE[rawModule] ?? rawModule;
  const action = rawAction === '*' || rawAction === 'read' ? rawAction : 'write';
  return { module, action };
}

/** Does a set of granted capabilities cover `required`? Write access includes read access. */
export function can(granted: readonly string[], required: string): boolean {
  const need = normalise(required);
  return granted.some((cap) => {
    const has = normalise(cap);
    if (has.module === '*') return has.action === '*';
    if (has.module !== need.module) return false;
    return has.action === '*' || has.action === need.action || (has.action === 'write' && need.action === 'read');
  });
}

export async function loadAccess(tenantId: string, userId: string): Promise<{ capabilities: string[]; roles: string[] }> {
  const rows = rowsOf(await sharedDb.execute(sql`
    SELECT r."name", r."capabilities"
    FROM "userRoles" ur
    JOIN "roles" r ON r."id" = ur."roleId" AND r."tenantId"::text = ${tenantId}
    JOIN "users" u ON u."id" = ur."userId"
    WHERE u."id" = ${userId}::uuid AND u."tenantId" = ${tenantId} AND u."status" = 'active'
  `));
  return {
    capabilities: rows.flatMap((r) => (Array.isArray(r['capabilities']) ? (r['capabilities'] as string[]) : [])),
    roles: rows.map((r) => String(r['name'])),
  };
}

export async function userCan(tenantId: string, userId: string, required: string): Promise<boolean> {
  return can((await loadAccess(tenantId, userId)).capabilities, required);
}

// ── Route policy ──────────────────────────────────────────────

interface Rule {
  prefix: string;
  read?: string;
  write?: string;
}

/**
 * Which permission each API module needs. Anything not listed is open to every signed-in
 * member of the tenant. Longer prefixes win.
 */
export const ROUTE_POLICY: Rule[] = [
  { prefix: '/payroll', read: 'payroll:read', write: 'payroll:write' },
  { prefix: '/payroll-runs', read: 'payroll:read', write: 'payroll:write' },
  { prefix: '/hr', read: 'hr:read', write: 'hr:write' },
  { prefix: '/finance', read: 'invoices:read', write: 'invoices:write' },
  { prefix: '/invoices', read: 'invoices:read', write: 'invoices:write' },
  { prefix: '/recurring-invoices', read: 'invoices:read', write: 'invoices:write' },
  { prefix: '/budgets', read: 'invoices:read', write: 'budgets:write' },
  { prefix: '/contracts', read: 'invoices:read', write: 'invoices:write' },
  { prefix: '/reports', read: 'reports:read', write: 'reports:read' },
  { prefix: '/analytics', read: 'reports:read', write: 'reports:read' },
  { prefix: '/crm', write: 'crm:write' },
  { prefix: '/crm-tables', write: 'crm:write' },
  { prefix: '/crm-intel', write: 'crm:write' },
  { prefix: '/crm-sequences', write: 'crm:write' },
  { prefix: '/crm-quotes', write: 'crm:write' },
  { prefix: '/crm-scheduler', write: 'crm:write' },
  { prefix: '/crm-ai', write: 'crm:write' },
  { prefix: '/crm-mailbox', write: 'crm:write' },
  // Mail and calendar sign-in, used by the two pages above.
  { prefix: '/connections', write: 'crm:write' },
  { prefix: '/crm-quota', write: 'crm:write' },
  // Transcripts and recordings are only for people who work with customers.
  { prefix: '/crm-calls', read: 'crm:write', write: 'crm:write' },
  { prefix: '/crm-calls/settings', read: 'crm:write', write: 'settings:write' },
  { prefix: '/crm-chat', read: 'crm:write', write: 'crm:write' },
  { prefix: '/crm-chat/widgets', read: 'crm:write', write: 'settings:write' },
  { prefix: '/crm-subscriptions', read: 'crm:read', write: 'crm:write' },
  { prefix: '/crm-campaigns', read: 'crm:write', write: 'crm:write' },
  { prefix: '/crm-surveys', read: 'crm:write', write: 'crm:write' },
  { prefix: '/support', write: 'support:write' },
  { prefix: '/inventory', write: 'inventory:write' },
  { prefix: '/sales', write: 'orders:write' },
  { prefix: '/purchasing', write: 'orders:write' },
  { prefix: '/grn', write: 'orders:write' },
  { prefix: '/vendors', write: 'orders:write' },
  { prefix: '/catalog', write: 'inventory:write' },
  { prefix: '/currencies', write: 'invoices:write' },
  { prefix: '/privacy', read: 'settings:read', write: 'settings:write' },
  { prefix: '/workflows', write: 'workflows:write' },
  { prefix: '/users', write: 'settings:write' },
  { prefix: '/roles', write: 'settings:write' },
  { prefix: '/config', read: 'settings:read', write: 'settings:write' },
  { prefix: '/setup', write: 'settings:write' },
  { prefix: '/tenant-settings', write: 'settings:write' },
  { prefix: '/channels', write: 'settings:write' },
  // Linking your own chat account is something every member does for themselves.
  { prefix: '/channels/links' },
  { prefix: '/notification-channels', read: 'settings:read', write: 'settings:write' },
  { prefix: '/plugins', write: 'settings:write' },
  { prefix: '/integrations', read: 'settings:read', write: 'settings:write' },
  { prefix: '/webhooks', read: 'settings:read', write: 'settings:write' },
  { prefix: '/api-keys', read: 'settings:read', write: 'settings:write' },
  { prefix: '/audit', read: 'settings:read', write: 'settings:write' },
  { prefix: '/email-log', read: 'settings:read', write: 'settings:write' },
  { prefix: '/approval-chains', write: 'settings:write' },
  { prefix: '/custom-fields', write: 'settings:write' },
  { prefix: '/tax-rates', write: 'settings:write' },
  { prefix: '/import-export', read: 'settings:read', write: 'settings:write' },
  { prefix: '/job-queues', read: 'admin:read', write: 'admin:write' },
];

const SORTED = [...ROUTE_POLICY].sort((a, b) => b.prefix.length - a.prefix.length);

/** The permission a request needs, or null when any signed-in member may make it. */
export function requiredPermission(method: string, path: string): string | null {
  // Match the way the router does: collapse nothing, but ignore the API mount point.
  const local = path.replace(/^\/api\/v1(?=\/)/, '');
  const rule = SORTED.find((r) => local === r.prefix || local.startsWith(`${r.prefix}/`));
  if (!rule) return null;
  return (method === 'GET' || method === 'HEAD' || method === 'OPTIONS' ? rule.read : rule.write) ?? null;
}
