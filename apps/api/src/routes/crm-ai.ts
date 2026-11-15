// AI writing and automation for the CRM (/api/v1/crm-ai) plus lead
// assignment rules (/api/v1/crm-ai/assignment-rules).

import { Hono, type Context } from 'hono';
import { sql } from 'drizzle-orm';
import { sharedDb } from '../shared.js';
import type { TenantContext } from '../middleware/tenant-context.js';
import { handleRouteError } from '../lib/api-error.js';
import { loadContext, draftFollowUp, summarize, extractMeetingNotes, buildDigest, AiUnavailableError } from '../lib/crm-ai.js';
import { validateRule, RULE_FIELDS, RULE_OPS } from '../lib/assignment.js';
import { assignContacts } from '../lib/assign-runner.js';
import { notifyEvent } from '../lib/notify.js';

export const crmAiRouter = new Hono<{ Variables: TenantContext }>();

type Row = Record<string, unknown>;
type C = Context<{ Variables: TenantContext }>;
const rowsOf = (r: unknown): Row[] => ((r as { rows?: Row[] }).rows ?? (r as Row[])) ?? [];

const wrap = (label: string, fn: (c: C) => Promise<Response>) => async (c: C) => {
  try {
    return await fn(c);
  } catch (err) {
    if (err instanceof AiUnavailableError) return c.json({ error: err.message }, 503);
    return handleRouteError(c, err, label);
  }
};

async function body(c: C): Promise<Row> {
  try {
    const b = await c.req.json<Row>();
    return b && typeof b === 'object' ? b : {};
  } catch {
    return {};
  }
}

const idsOf = (b: Row) => ({
  contactId: typeof b['contactId'] === 'string' ? b['contactId'] : null,
  dealId: typeof b['dealId'] === 'string' ? b['dealId'] : null,
});

async function context(c: C, b: Row) {
  const ids = idsOf(b);
  if (!ids.contactId && !ids.dealId) return { error: c.json({ error: 'contactId or dealId is required' }, 400) };
  const ctx = await loadContext(c.get('tenantCtx').tenantId, ids);
  if (!ctx) return { error: c.json({ error: 'Contact or deal not found' }, 404) };
  return { ctx, ids };
}

// ── AI writing ────────────────────────────────────────────────

crmAiRouter.post('/draft-email', wrap('POST /crm-ai/draft-email', async (c) => {
  const { tenantId } = c.get('tenantCtx');
  const b = await body(c);
  const r = await context(c, b);
  if ('error' in r) return r.error!;
  const sender = rowsOf(await sharedDb.execute(sql`SELECT "smtpFromName" FROM "tenantSettings" WHERE "tenantId" = ${tenantId}`))[0];
  const draft = await draftFollowUp(tenantId, r.ctx, {
    goal: typeof b['goal'] === 'string' ? b['goal'] : undefined,
    tone: typeof b['tone'] === 'string' ? b['tone'] : undefined,
    senderName: (sender?.['smtpFromName'] as string) ?? undefined,
  });
  return c.json({ ...draft, to: r.ctx.contact?.['email'] ?? null });
}));

crmAiRouter.post('/summarize', wrap('POST /crm-ai/summarize', async (c) => {
  const { tenantId, identityId } = c.get('tenantCtx');
  const b = await body(c);
  const r = await context(c, b);
  if ('error' in r) return r.error!;
  const s = await summarize(tenantId, r.ctx);
  if (b['save'] === true) {
    const text = [s.summary, s.nextSteps.length ? `\nNext steps:\n- ${s.nextSteps.join('\n- ')}` : '', s.risks.length ? `\nRisks:\n- ${s.risks.join('\n- ')}` : ''].join('');
    await sharedDb.execute(sql`
      INSERT INTO "crmActivities" ("tenantId", type, subject, body, "contactId", "dealId", "ownerId", "completedAt", metadata)
      VALUES (${tenantId}, 'note', 'AI summary', ${text}, ${(r.ctx.contact?.['id'] as string) ?? null}, ${r.ids.dealId}, ${identityId}, now(),
        ${JSON.stringify({ ai: true, kind: 'summary' })}::jsonb)
    `);
  }
  return c.json(s);
}));

// Paste meeting notes or a call transcript: get a summary note plus tasks.
crmAiRouter.post('/meeting-notes', wrap('POST /crm-ai/meeting-notes', async (c) => {
  const { tenantId, identityId } = c.get('tenantCtx');
  const b = await body(c);
  const notes = typeof b['notes'] === 'string' ? b['notes'].trim() : '';
  if (notes.length < 20) return c.json({ error: 'notes must be at least 20 characters' }, 400);
  const r = await context(c, b);
  if ('error' in r) return r.error!;
  const m = await extractMeetingNotes(tenantId, r.ctx, notes);
  const contactId = (r.ctx.contact?.['id'] as string) ?? null;
  const createTasks = b['createTasks'] !== false;
  const text = [m.summary, m.decisions.length ? `\nDecisions:\n- ${m.decisions.join('\n- ')}` : ''].join('');
  await sharedDb.execute(sql`
    INSERT INTO "crmActivities" ("tenantId", type, subject, body, "contactId", "dealId", "ownerId", "completedAt", metadata)
    VALUES (${tenantId}, 'note', 'Meeting summary', ${text}, ${contactId}, ${r.ids.dealId}, ${identityId}, now(),
      ${JSON.stringify({ ai: true, kind: 'meeting_notes', actionItems: m.actionItems })}::jsonb)
  `);
  if (createTasks && m.actionItems.length) {
    await sharedDb.execute(sql`
      INSERT INTO "crmActivities" ("tenantId", type, subject, "contactId", "dealId", "ownerId", "dueAt", metadata)
      SELECT ${tenantId}, 'task', x->>'task', ${contactId}, ${r.ids.dealId}, ${identityId},
        now() + make_interval(days => (x->>'dueInDays')::int), ${JSON.stringify({ ai: true, kind: 'action_item' })}::jsonb
      FROM jsonb_array_elements(${JSON.stringify(m.actionItems)}::jsonb) x
    `);
  }
  return c.json({ ...m, tasksCreated: createTasks ? m.actionItems.length : 0 });
}));

// ── Daily digest ──────────────────────────────────────────────

crmAiRouter.get('/digest', wrap('GET /crm-ai/digest', async (c) => {
  const { tenantId } = c.get('tenantCtx');
  return c.json(await buildDigest(tenantId, c.req.query('ownerId') ?? null));
}));

crmAiRouter.post('/digest/send', wrap('POST /crm-ai/digest/send', async (c) => {
  const { tenantId } = c.get('tenantCtx');
  const d = await buildDigest(tenantId, null);
  const r = await notifyEvent(tenantId, 'crm.daily_digest', { title: 'Your pipeline today', text: d.text, link: '/dashboard/crm/insights' });
  return c.json({ ...r, digest: d });
}));

// ── Assignment rules ──────────────────────────────────────────

crmAiRouter.get('/assignment-rules/schema', (c) => c.json({ fields: RULE_FIELDS, ops: RULE_OPS }));

crmAiRouter.get('/assignment-rules', wrap('GET /crm-ai/assignment-rules', async (c) => {
  const { tenantId } = c.get('tenantCtx');
  return c.json(rowsOf(await sharedDb.execute(sql`
    SELECT * FROM "crmAssignmentRules" WHERE "tenantId" = ${tenantId} ORDER BY priority, "createdAt"
  `)));
}));

crmAiRouter.post('/assignment-rules', wrap('POST /crm-ai/assignment-rules', async (c) => {
  const { tenantId } = c.get('tenantCtx');
  const b = await body(c);
  const err = validateRule(b, true);
  if (err) return c.json({ error: err }, 400);
  const row = rowsOf(await sharedDb.execute(sql`
    INSERT INTO "crmAssignmentRules" ("tenantId", name, priority, conditions, "ownerIds", active)
    VALUES (${tenantId}, ${String(b['name']).trim()}, ${(b['priority'] as number) ?? 100}, ${JSON.stringify(b['conditions'] ?? [])}::jsonb,
      ${JSON.stringify(b['ownerIds'])}::jsonb, ${b['active'] !== false})
    RETURNING *
  `))[0];
  return c.json(row, 201);
}));

crmAiRouter.patch('/assignment-rules/:id', wrap('PATCH /crm-ai/assignment-rules/:id', async (c) => {
  const { tenantId } = c.get('tenantCtx');
  const b = await body(c);
  const err = validateRule(b, false);
  if (err) return c.json({ error: err }, 400);
  const row = rowsOf(await sharedDb.execute(sql`
    UPDATE "crmAssignmentRules" SET
      name = COALESCE(${(b['name'] as string) ?? null}, name),
      priority = COALESCE(${(b['priority'] as number) ?? null}::int, priority),
      conditions = COALESCE(${b['conditions'] !== undefined ? JSON.stringify(b['conditions']) : null}::jsonb, conditions),
      "ownerIds" = COALESCE(${b['ownerIds'] !== undefined ? JSON.stringify(b['ownerIds']) : null}::jsonb, "ownerIds"),
      active = COALESCE(${(b['active'] as boolean) ?? null}::boolean, active),
      "updatedAt" = now()
    WHERE id = ${c.req.param('id')!} AND "tenantId" = ${tenantId}
    RETURNING *
  `))[0];
  return row ? c.json(row) : c.json({ error: 'Not found' }, 404);
}));

crmAiRouter.delete('/assignment-rules/:id', wrap('DELETE /crm-ai/assignment-rules/:id', async (c) => {
  const { tenantId } = c.get('tenantCtx');
  const r = await sharedDb.execute(sql`DELETE FROM "crmAssignmentRules" WHERE id = ${c.req.param('id')!} AND "tenantId" = ${tenantId} RETURNING id`);
  return rowsOf(r)[0] ? c.json({ ok: true }) : c.json({ error: 'Not found' }, 404);
}));

// Run rules over unassigned contacts (or a list), e.g. after a CSV import.
crmAiRouter.post('/assignment-rules/apply', wrap('POST /crm-ai/assignment-rules/apply', async (c) => {
  const { tenantId } = c.get('tenantCtx');
  const b = await body(c);
  const ids = Array.isArray(b['contactIds']) ? (b['contactIds'] as unknown[]).map(String).slice(0, 5000) : 'unassigned';
  const results = await assignContacts(tenantId, ids, { reassign: b['reassign'] === true });
  return c.json({ assigned: results.filter((r) => r.ruleId && r.ownerId).length, unmatched: results.filter((r) => !r.ruleId).length, results });
}));
