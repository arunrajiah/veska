// Applies assignment rules to contacts. The round-robin pick is a single
// atomic UPDATE ... RETURNING, so concurrent leads never get the same slot.

import { sql } from 'drizzle-orm';
import { sharedDb } from '../shared.js';
import { pickRule, ruleRecord, type Rule } from './assignment.js';

type Row = Record<string, unknown>;
const rowsOf = (r: unknown): Row[] => ((r as { rows?: Row[] }).rows ?? (r as Row[])) ?? [];

export async function loadRules(tenantId: string): Promise<Array<Rule & Row>> {
  return rowsOf(await sharedDb.execute(sql`
    SELECT * FROM "crmAssignmentRules" WHERE "tenantId" = ${tenantId} AND active ORDER BY priority, "createdAt"
  `)).map((r) => ({ ...r, id: String(r['id']), priority: Number(r['priority']), conditions: (r['conditions'] ?? []) as Rule['conditions'], ownerIds: (r['ownerIds'] ?? []) as string[] }));
}

/** Next owner from a rule's pool, advancing its pointer atomically. */
async function nextOwner(rule: Rule): Promise<string | null> {
  const r = rowsOf(await sharedDb.execute(sql`
    UPDATE "crmAssignmentRules" SET "rrIndex" = "rrIndex" + 1, matches = matches + 1, "updatedAt" = now()
    WHERE id = ${rule.id} RETURNING "rrIndex", "ownerIds"
  `))[0];
  const pool = (r?.['ownerIds'] ?? rule.ownerIds) as string[];
  if (!pool.length) return null;
  return pool[(Number(r?.['rrIndex'] ?? 1) - 1) % pool.length] ?? null;
}

/**
 * Assign owners to the given contacts (only those without one, unless
 * `reassign`). Returns what happened per contact. Unmatched contacts keep
 * their current owner.
 */
export async function assignContacts(
  tenantId: string,
  contactIds: string[] | 'unassigned',
  opts: { reassign?: boolean; rules?: Array<Rule & Row> } = {},
): Promise<Array<{ contactId: string; ruleId: string | null; ownerId: string | null }>> {
  const rules = opts.rules ?? (await loadRules(tenantId));
  if (!rules.length) return [];
  const contacts = rowsOf(await sharedDb.execute(sql`
    SELECT ct.*, row_to_json(co.*) AS company FROM "crmContacts" ct
    LEFT JOIN "crmCompanies" co ON co.id = ct."companyId"
    WHERE ct."tenantId" = ${tenantId}
      AND ${contactIds === 'unassigned'
        ? sql`ct."ownerId" IS NULL`
        : sql`ct.id IN (SELECT jsonb_array_elements_text(${JSON.stringify(contactIds)}::jsonb))`}
    LIMIT 5000
  `));
  const out: Array<{ contactId: string; ruleId: string | null; ownerId: string | null }> = [];
  for (const ct of contacts) {
    const id = String(ct['id']);
    if (ct['ownerId'] && !opts.reassign) continue;
    const rule = pickRule(rules, ruleRecord(ct, (ct['company'] ?? {}) as Row));
    if (!rule) {
      out.push({ contactId: id, ruleId: null, ownerId: (ct['ownerId'] as string) ?? null });
      continue;
    }
    const owner = await nextOwner(rule);
    if (owner) {
      await sharedDb.execute(sql`UPDATE "crmContacts" SET "ownerId" = ${owner}, "updatedAt" = now() WHERE id = ${id} AND "tenantId" = ${tenantId}`);
      // Open deals follow their contact's new owner when they had none.
      await sharedDb.execute(sql`UPDATE "crmDeals" SET "ownerId" = ${owner} WHERE "tenantId" = ${tenantId} AND "contactId" = ${id} AND "ownerId" IS NULL AND status = 'open'`);
    }
    out.push({ contactId: id, ruleId: rule.id, ownerId: owner });
  }
  return out;
}

/** Best-effort single-contact assignment for create paths. Never throws. */
export async function autoAssign(tenantId: string, contactId: string): Promise<string | null> {
  try {
    const [r] = await assignContacts(tenantId, [contactId]);
    return r?.ownerId ?? null;
  } catch (err) {
    console.warn('[assignment] auto-assign failed:', err instanceof Error ? err.message : err);
    return null;
  }
}
