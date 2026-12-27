import { sql } from 'drizzle-orm';
import { sharedDb } from '../shared.js';
import { can, loadAccess } from './permissions.js';

type Row = Record<string, unknown>;
const rowsOf = (r: unknown): Row[] => (r as { rows?: Row[] }).rows ?? (r as Row[]) ?? [];

export interface ApprovalStep {
  approverRole?: string | null;
  approverUserId?: string | null;
  label?: string | null;
}

export interface Decider {
  tenantId: string;
  userId: string;
  identityId: string;
}

/** Who may decide when no chain says so: whoever could make the change themselves. */
const FALLBACK: Record<string, string> = {
  expense: 'invoices:write',
  invoice: 'invoices:write',
  purchaseorder: 'invoices:write',
  leaverequest: 'hr:write',
};

export function stepsOf(value: unknown): ApprovalStep[] {
  return Array.isArray(value) ? (value as ApprovalStep[]) : [];
}

/** Null when this person may decide the step, otherwise the reason they may not. */
export function decisionProblem(
  who: { userId: string; identityId: string; capabilities: string[]; roles: string[] },
  request: { entityType: string; requestedBy: string | null; step?: ApprovalStep },
): string | null {
  // Admins can always decide, so that a request is never stuck with nobody able to act on it.
  if (can(who.capabilities, '*')) return null;
  if (request.requestedBy && [who.userId, who.identityId].includes(request.requestedBy)) {
    return 'You cannot decide your own request';
  }
  const step = request.step;
  if (step?.approverUserId) {
    return [who.userId, who.identityId].includes(step.approverUserId) ? null : 'This step is assigned to someone else';
  }
  if (step?.approverRole) {
    const wanted = step.approverRole.toLowerCase();
    return who.roles.some((r) => r.toLowerCase() === wanted) ? null : `Only the ${step.approverRole} role can decide this step`;
  }
  const needed = FALLBACK[request.entityType.toLowerCase().replace(/_/g, '')] ?? 'settings:write';
  return can(who.capabilities, needed) ? null : 'You do not have permission to decide this request';
}

export async function checkDecider(who: Decider, request: Parameters<typeof decisionProblem>[1]): Promise<string | null> {
  return decisionProblem({ ...who, ...(await loadAccess(who.tenantId, who.userId)) }, request);
}

/** The people a step should notify. */
export async function stepApprovers(tenantId: string, step: ApprovalStep | undefined): Promise<Array<{ email: string; name: string }>> {
  const userId = step?.approverUserId ?? null;
  const role = step?.approverRole ?? 'Admin';
  return rowsOf(await sharedDb.execute(sql`
    SELECT DISTINCT u.email, u.name FROM "users" u
    LEFT JOIN "userRoles" ur ON ur."userId" = u.id
    LEFT JOIN "roles" r ON r.id = ur."roleId"
    WHERE u."tenantId" = ${tenantId} AND u.status = 'active'
      AND CASE WHEN ${userId}::text IS NOT NULL
        THEN u.id::text = ${userId} OR u."identityId"::text = ${userId}
        ELSE lower(r.name) = lower(${role}) END
  `)).map((r) => ({ email: String(r['email']), name: String(r['name'] ?? '') }));
}

export async function personByAnyId(tenantId: string, id: string | null): Promise<{ email: string; name: string } | null> {
  if (!id) return null;
  const row = rowsOf(await sharedDb.execute(sql`
    SELECT email, name FROM "users" WHERE "tenantId" = ${tenantId} AND (id::text = ${id} OR "identityId"::text = ${id}) LIMIT 1
  `))[0];
  return row ? { email: String(row['email']), name: String(row['name'] ?? '') } : null;
}

/** Status an entity takes once its approval is finished. */
const ENTITY_STATUS: Record<string, { approved: string; rejected: string }> = {
  invoice: { approved: 'sent', rejected: 'rejected' },
  purchaseorder: { approved: 'approved', rejected: 'rejected' },
  expense: { approved: 'approved', rejected: 'rejected' },
  leaverequest: { approved: 'approved', rejected: 'rejected' },
};

export type TriggerOutcome =
  | { ok: false; status: 403 | 404 | 409; error: string }
  | {
      ok: true;
      finished: boolean;
      entityType: string;
      entityId: string;
      requestedBy: string | null;
      before: Row;
      after: Row;
    };

/** Record one decision on a pending trigger, moving to the next step or finishing it. */
export async function decideTrigger(
  who: Decider,
  triggerId: string,
  decision: 'approved' | 'rejected',
  reason?: string,
): Promise<TriggerOutcome> {
  const row = rowsOf(await sharedDb.execute(sql`
    SELECT t."entityType", t."entityId", t."requestedBy", t."currentStep", t.status, ac.steps
    FROM "approvalTriggers" t
    LEFT JOIN "approvalChains" ac ON ac.id = t."chainId" AND ac."tenantId" = t."tenantId"::text
    WHERE t.id::text = ${triggerId} AND t."tenantId"::text = ${who.tenantId}
  `))[0];
  if (!row) return { ok: false, status: 404, error: 'Approval request not found' };
  if (row['status'] !== 'pending') return { ok: false, status: 409, error: `Request is already ${String(row['status'])}` };

  const steps = stepsOf(row['steps']);
  const current = Number(row['currentStep']);
  const entityType = String(row['entityType']);
  const requestedBy = (row['requestedBy'] as string | null) ?? null;
  const problem = await checkDecider(who, { entityType, requestedBy, step: steps[current] });
  if (problem) return { ok: false, status: 403, error: problem };

  const more = decision === 'approved' && current + 1 < steps.length;
  // The step is part of the condition, so two people clicking at once count as one decision.
  const claimed = rowsOf(await sharedDb.execute(sql`
    UPDATE "approvalTriggers" SET
      status = ${more ? 'pending' : decision},
      "currentStep" = ${more ? current + 1 : current},
      "approvedBy" = CASE WHEN ${decision}::text = 'approved' THEN ${who.identityId} ELSE "approvedBy" END,
      "rejectedBy" = CASE WHEN ${decision}::text = 'rejected' THEN ${who.identityId} ELSE "rejectedBy" END,
      "rejectionReason" = CASE WHEN ${decision}::text = 'rejected' THEN ${reason ?? null} ELSE "rejectionReason" END,
      metadata = jsonb_set(COALESCE(metadata, '{}'::jsonb), '{decisions}',
        COALESCE(metadata->'decisions', '[]'::jsonb) || ${JSON.stringify([{ step: current, by: who.identityId, decision, reason: reason ?? null, at: new Date().toISOString() }])}::jsonb),
      "updatedAt" = now()
    WHERE id::text = ${triggerId} AND "tenantId"::text = ${who.tenantId} AND status = 'pending' AND "currentStep" = ${current}
    RETURNING id
  `));
  if (!claimed.length) return { ok: false, status: 409, error: 'Someone else has just decided this step' };

  const entityId = String(row['entityId']);
  const status = ENTITY_STATUS[entityType.toLowerCase().replace(/_/g, '')]?.[decision];
  const before = (rowsOf(await sharedDb.execute(sql`
    SELECT data FROM "entityRecords" WHERE id::text = ${entityId} AND "tenantId"::text = ${who.tenantId}
  `))[0]?.['data'] ?? {}) as Row;
  let after = before;
  if (!more && status) {
    after = { ...before, status };
    await sharedDb.execute(sql`
      UPDATE "entityRecords" SET data = data || ${JSON.stringify({ status })}::jsonb, "updatedAt" = now()
      WHERE id::text = ${entityId} AND "tenantId"::text = ${who.tenantId}
    `);
  }
  return { ok: true, finished: !more, entityType, entityId, requestedBy, before, after };
}

export async function pendingTriggerFor(tenantId: string, entityId: string): Promise<string | null> {
  const row = rowsOf(await sharedDb.execute(sql`
    SELECT id FROM "approvalTriggers"
    WHERE "tenantId"::text = ${tenantId} AND "entityId"::text = ${entityId} AND status = 'pending'
    ORDER BY "createdAt" DESC LIMIT 1
  `))[0];
  return row ? String(row['id']) : null;
}
