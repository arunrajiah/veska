// CRM intelligence API: activity timeline, tasks, lead scoring, duplicate
// detection and merge, weighted forecast, deal health with next best action,
// multiple pipelines, industry presets, lost-reason analytics and web-to-lead
// forms. Mounted at /api/v1/crm-intel (session) and /forms (public submit).

import { Hono } from 'hono';
import { sql } from 'drizzle-orm';
import { sharedDb, sharedQueueService } from '../shared.js';
import type { TenantContext } from '../middleware/tenant-context.js';
import { handleRouteError } from '../lib/api-error.js';
import {
  scoreContact,
  findDuplicates,
  mergeContactRecords,
  buildForecast,
  assessDeal,
  nextRoundRobin,
  INDUSTRY_PRESETS,
  getPreset,
  type ContactLike,
  type DealLike,
  type ActivityLike,
} from '../lib/crm-intelligence.js';
import { publicBase, verifyUnsubscribe } from '../lib/sequences.js';
import { autoAssign } from '../lib/assign-runner.js';
import { notifyEvent } from '../lib/notify.js';

export const crmIntelRouter = new Hono<{ Variables: TenantContext }>();

type Row = Record<string, unknown>;
const rowsOf = (r: unknown): Row[] => ((r as { rows?: Row[] }).rows ?? (r as Row[])) ?? [];

export const ACTIVITY_TYPES = [
  'note', 'call', 'email', 'meeting', 'task', 'sms', 'whatsapp', 'stage_change', 'form_submission', 'merge',
] as const;

async function triggerWorkflow(tenantId: string, workflowName: string, context: Record<string, unknown>) {
  try {
    await (sharedQueueService.enqueue as (n: string, p: Record<string, unknown>) => Promise<unknown>)(
      'workflow.trigger',
      { tenantId, workflowName, context },
    );
  } catch {
    // Workflow fan-out is best effort; never fail the CRM write because of it.
  }
}

// ── Activities and tasks ──────────────────────────────────────

crmIntelRouter.get('/activities', async (c) => {
  try {
    const { tenantId } = c.get('tenantCtx');
    const contactId = c.req.query('contactId') ?? null;
    const dealId = c.req.query('dealId') ?? null;
    const type = c.req.query('type') ?? null;
    const limit = Math.min(Number(c.req.query('limit') ?? 100) || 100, 500);
    const result = await sharedDb.execute(sql`
      SELECT * FROM "crmActivities"
      WHERE "tenantId" = ${tenantId}
        AND (${contactId}::text IS NULL OR "contactId" = ${contactId})
        AND (${dealId}::text IS NULL OR "dealId" = ${dealId})
        AND (${type}::text IS NULL OR type = ${type})
      ORDER BY "createdAt" DESC
      LIMIT ${limit}
    `);
    return c.json(rowsOf(result));
  } catch (err) {
    return handleRouteError(c, err, 'GET /crm-intel/activities');
  }
});

interface ActivityBody {
  type?: string;
  subject?: string;
  body?: string;
  content?: string;
  contactId?: string;
  dealId?: string;
  ownerId?: string;
  authorId?: string;
  dueAt?: string;
  completedAt?: string;
  outcome?: string;
  durationMinutes?: number;
  metadata?: Record<string, unknown>;
}

async function insertActivity(tenantId: string, b: ActivityBody) {
  const result = await sharedDb.execute(sql`
    INSERT INTO "crmActivities" (
      "tenantId", type, subject, body, "contactId", "dealId", "ownerId",
      "dueAt", "completedAt", outcome, "durationMinutes", metadata
    ) VALUES (
      ${tenantId}, ${b.type ?? 'note'}, ${b.subject ?? null}, ${b.body ?? b.content ?? null},
      ${b.contactId ?? null}, ${b.dealId ?? null}, ${b.ownerId ?? b.authorId ?? null},
      ${b.dueAt ?? null}::timestamptz, ${b.completedAt ?? null}::timestamptz,
      ${b.outcome ?? null}, ${b.durationMinutes ?? null},
      ${JSON.stringify(b.metadata ?? {})}::jsonb
    ) RETURNING *
  `);
  return rowsOf(result)[0];
}

crmIntelRouter.post('/activities', async (c) => {
  try {
    const { tenantId, identityId } = c.get('tenantCtx');
    const b = await c.req.json<ActivityBody>();
    if (!b.type || !(ACTIVITY_TYPES as readonly string[]).includes(b.type)) {
      return c.json({ error: `type must be one of ${ACTIVITY_TYPES.join(', ')}` }, 400);
    }
    if (!b.contactId && !b.dealId) return c.json({ error: 'contactId or dealId is required' }, 400);
    const row = await insertActivity(tenantId, { ownerId: identityId, ...b });
    return c.json(row, 201);
  } catch (err) {
    return handleRouteError(c, err, 'POST /crm-intel/activities');
  }
});

// Notes shortcut used by the AI agent's create_crm_note tool.
crmIntelRouter.post('/notes', async (c) => {
  try {
    const { tenantId, identityId } = c.get('tenantCtx');
    const b = await c.req.json<ActivityBody>();
    if (!(b.content ?? b.body)) return c.json({ error: 'content is required' }, 400);
    if (!b.contactId && !b.dealId) return c.json({ error: 'contactId or dealId is required' }, 400);
    const row = await insertActivity(tenantId, { ownerId: identityId, ...b, type: 'note' });
    return c.json(row, 201);
  } catch (err) {
    return handleRouteError(c, err, 'POST /crm-intel/notes');
  }
});

crmIntelRouter.patch('/activities/:id', async (c) => {
  try {
    const { tenantId } = c.get('tenantCtx');
    const b = await c.req.json<ActivityBody & { complete?: boolean }>();
    const completedAt = b.complete ? new Date().toISOString() : (b.completedAt ?? null);
    const result = await sharedDb.execute(sql`
      UPDATE "crmActivities" SET
        subject = COALESCE(${b.subject ?? null}, subject),
        body = COALESCE(${b.body ?? null}, body),
        "dueAt" = COALESCE(${b.dueAt ?? null}::timestamptz, "dueAt"),
        "completedAt" = COALESCE(${completedAt}::timestamptz, "completedAt"),
        outcome = COALESCE(${b.outcome ?? null}, outcome)
      WHERE id = ${c.req.param('id')} AND "tenantId" = ${tenantId}
      RETURNING *
    `);
    const row = rowsOf(result)[0];
    if (!row) return c.json({ error: 'Not found' }, 404);
    return c.json(row);
  } catch (err) {
    return handleRouteError(c, err, 'PATCH /crm-intel/activities/:id');
  }
});

crmIntelRouter.delete('/activities/:id', async (c) => {
  try {
    const { tenantId } = c.get('tenantCtx');
    const result = await sharedDb.execute(sql`
      DELETE FROM "crmActivities" WHERE id = ${c.req.param('id')} AND "tenantId" = ${tenantId} RETURNING id
    `);
    if (!rowsOf(result)[0]) return c.json({ error: 'Not found' }, 404);
    return c.json({ ok: true });
  } catch (err) {
    return handleRouteError(c, err, 'DELETE /crm-intel/activities/:id');
  }
});

// Open tasks: overdue and due within N days, optionally for one owner ("my day").
crmIntelRouter.get('/tasks', async (c) => {
  try {
    const { tenantId } = c.get('tenantCtx');
    const ownerId = c.req.query('ownerId') ?? null;
    const days = Math.min(Number(c.req.query('days') ?? 7) || 7, 365);
    const result = await sharedDb.execute(sql`
      SELECT a.*, ct.name AS "contactName", d.title AS "dealTitle"
      FROM "crmActivities" a
      LEFT JOIN "crmContacts" ct ON ct.id = a."contactId"
      LEFT JOIN "crmDeals" d ON d.id = a."dealId"
      WHERE a."tenantId" = ${tenantId}
        AND a.type = 'task' AND a."completedAt" IS NULL
        AND (a."dueAt" IS NULL OR a."dueAt" <= now() + make_interval(days => ${days}::int))
        AND (${ownerId}::text IS NULL OR a."ownerId" = ${ownerId})
      ORDER BY a."dueAt" ASC NULLS LAST
      LIMIT 500
    `);
    return c.json(rowsOf(result));
  } catch (err) {
    return handleRouteError(c, err, 'GET /crm-intel/tasks');
  }
});

// ── Lead scoring ──────────────────────────────────────────────

async function loadScoringInputs(tenantId: string, contactIds: string[] | null) {
  const [contacts, activities, deals] = await Promise.all([
    sharedDb.execute(sql`
      SELECT * FROM "crmContacts" WHERE "tenantId" = ${tenantId}
        AND (${contactIds ? JSON.stringify(contactIds) : null}::jsonb IS NULL
             OR id IN (SELECT jsonb_array_elements_text(${contactIds ? JSON.stringify(contactIds) : '[]'}::jsonb)))
      LIMIT 5000
    `),
    sharedDb.execute(sql`
      SELECT "contactId", type, "createdAt", "completedAt" FROM "crmActivities"
      WHERE "tenantId" = ${tenantId} AND "contactId" IS NOT NULL AND "createdAt" > now() - interval '180 days'
    `),
    sharedDb.execute(sql`
      SELECT id, "contactId", status, value FROM "crmDeals" WHERE "tenantId" = ${tenantId} AND "contactId" IS NOT NULL
    `),
  ]);
  const actBy = new Map<string, ActivityLike[]>();
  for (const a of rowsOf(activities) as unknown as ActivityLike[]) {
    const k = String(a.contactId);
    actBy.set(k, [...(actBy.get(k) ?? []), a]);
  }
  const dealBy = new Map<string, DealLike[]>();
  for (const d of rowsOf(deals) as unknown as DealLike[]) {
    const k = String(d.contactId);
    dealBy.set(k, [...(dealBy.get(k) ?? []), d]);
  }
  return { contacts: rowsOf(contacts) as unknown as ContactLike[], actBy, dealBy };
}

const GRADE_ORDER = { D: 0, C: 1, B: 2, A: 3 } as const;

/** Workflow events for grade changes, and an alert when a lead becomes grade A. */
async function announceGradeChanges(
  tenantId: string,
  scored: Array<{ id: string; name: string; previousGrade: string | null; grade: keyof typeof GRADE_ORDER; score: number; lifecycle: unknown }>,
) {
  // The first scoring of a contact is a baseline, not a change.
  const changed = scored.filter((s) => s.previousGrade && s.previousGrade !== s.grade);
  for (const s of changed.slice(0, 200)) {
    await triggerWorkflow(tenantId, 'lead_grade_changed', { contactId: s.id, from: s.previousGrade, to: s.grade, score: s.score });
  }
  const hot = changed.filter((s) => s.grade === 'A' && s.lifecycle === 'lead' && GRADE_ORDER[s.previousGrade as keyof typeof GRADE_ORDER] < 3);
  if (hot.length) {
    await notifyEvent(tenantId, 'crm.hot_lead', {
      title: hot.length === 1 ? `Hot lead: ${hot[0]!.name}` : `${hot.length} leads just became hot`,
      text: hot.slice(0, 10).map((h) => `${h.name} reached grade A (score ${h.score})`).join('\n'),
      link: hot.length === 1 ? `/dashboard/crm/leads/${hot[0]!.id}` : '/dashboard/crm/leads',
    }).catch(() => undefined);
  }
}

export async function scoreAndPersist(tenantId: string, contactIds: string[] | null) {
  const { contacts, actBy, dealBy } = await loadScoringInputs(tenantId, contactIds);
  const now = Date.now();
  const out = contacts.map((ct) => ({
    id: ct.id, name: ct.name, previousGrade: (ct['scoreGrade'] as string | null) ?? null, lifecycle: ct['lifecycleStage'],
    ...scoreContact(ct, actBy.get(ct.id), dealBy.get(ct.id), now),
  }));
  if (out.length) {
    const payload = JSON.stringify(out.map(({ id, score, grade }) => ({ id, score, grade })));
    await sharedDb.execute(sql`
      UPDATE "crmContacts" c SET score = (x->>'score')::int, "scoreGrade" = x->>'grade', "scoredAt" = now()
      FROM jsonb_array_elements(${payload}::jsonb) x
      WHERE c.id = x->>'id' AND c."tenantId" = ${tenantId}
    `);
    await announceGradeChanges(tenantId, out);
  }
  return out;
}

crmIntelRouter.post('/contacts/:id/score', async (c) => {
  try {
    const { tenantId } = c.get('tenantCtx');
    const [res] = await scoreAndPersist(tenantId, [c.req.param('id')]);
    if (!res) return c.json({ error: 'Not found' }, 404);
    return c.json(res);
  } catch (err) {
    return handleRouteError(c, err, 'POST /crm-intel/contacts/:id/score');
  }
});

crmIntelRouter.post('/contacts/score-all', async (c) => {
  try {
    const { tenantId } = c.get('tenantCtx');
    const res = await scoreAndPersist(tenantId, null);
    const dist = { A: 0, B: 0, C: 0, D: 0 };
    res.forEach((r) => dist[r.grade]++);
    const top = [...res].sort((a, b) => b.score - a.score).slice(0, 10);
    return c.json({ scored: res.length, distribution: dist, top });
  } catch (err) {
    return handleRouteError(c, err, 'POST /crm-intel/contacts/score-all');
  }
});

// ── Duplicates and merge ──────────────────────────────────────

crmIntelRouter.get('/duplicates', async (c) => {
  try {
    const { tenantId } = c.get('tenantCtx');
    const result = await sharedDb.execute(sql`
      SELECT id, name, email, phone, company, title, "createdAt" FROM "crmContacts"
      WHERE "tenantId" = ${tenantId} LIMIT 20000
    `);
    const contacts = rowsOf(result) as unknown as ContactLike[];
    const byId = new Map(contacts.map((x) => [x.id, x]));
    const groups = findDuplicates(contacts).map((g) => ({ ...g, contacts: g.ids.map((id) => byId.get(id)) }));
    return c.json(groups);
  } catch (err) {
    return handleRouteError(c, err, 'GET /crm-intel/duplicates');
  }
});

crmIntelRouter.post('/contacts/merge', async (c) => {
  try {
    const { tenantId, identityId } = c.get('tenantCtx');
    const { primaryId, duplicateIds } = await c.req.json<{ primaryId?: string; duplicateIds?: string[] }>();
    const dups = (duplicateIds ?? []).filter((d) => d && d !== primaryId);
    if (!primaryId || !dups.length) return c.json({ error: 'primaryId and duplicateIds are required' }, 400);

    const ids = JSON.stringify([primaryId, ...dups]);
    const found = rowsOf(await sharedDb.execute(sql`
      SELECT * FROM "crmContacts" WHERE "tenantId" = ${tenantId}
        AND id IN (SELECT jsonb_array_elements_text(${ids}::jsonb))
    `)) as unknown as ContactLike[];
    const primary = found.find((x) => x.id === primaryId);
    const others = found.filter((x) => x.id !== primaryId);
    if (!primary || others.length !== dups.length) return c.json({ error: 'Contacts not found' }, 404);

    const m = mergeContactRecords(primary, others);
    const dupJson = JSON.stringify(dups);
    const merged = await sharedDb.transaction(async (tx) => {
      const t = tx as unknown as typeof sharedDb;
      // Re-point everything at the primary, then delete the duplicates.
      await t.execute(sql`UPDATE "crmDeals" SET "contactId" = ${primaryId}
        WHERE "tenantId" = ${tenantId} AND "contactId" IN (SELECT jsonb_array_elements_text(${dupJson}::jsonb))`);
      await t.execute(sql`UPDATE "crmActivities" SET "contactId" = ${primaryId}
        WHERE "tenantId" = ${tenantId} AND "contactId" IN (SELECT jsonb_array_elements_text(${dupJson}::jsonb))`);
      await t.execute(sql`UPDATE "crmCalls" SET "contactId" = ${primaryId}
        WHERE "tenantId" = ${tenantId} AND "contactId" IN (SELECT jsonb_array_elements_text(${dupJson}::jsonb))`);
      for (const table of ['crmCampaignRecipients', 'crmSurveyAnswers', 'crmSubscriptions']) {
        await t.execute(sql`UPDATE ${sql.identifier(table)} SET "contactId" = ${primaryId}
          WHERE "tenantId" = ${tenantId} AND "contactId" IN (SELECT jsonb_array_elements_text(${dupJson}::jsonb))`);
      }
      await t.execute(sql`UPDATE "chatSessions" SET "contactId" = ${primaryId}
        WHERE "tenantId" = ${tenantId} AND "contactId" IN (SELECT jsonb_array_elements_text(${dupJson}::jsonb))`);
      const upd = await t.execute(sql`
        UPDATE "crmContacts" SET
          email = ${m.email ?? null}, phone = ${m.phone ?? null}, company = ${m.company ?? null},
          title = ${m.title ?? null}, "ownerId" = ${m.ownerId ?? null}, source = ${m.source ?? null},
          tags = ${JSON.stringify(m.tags ?? [])}::jsonb, notes = ${m.notes ?? null}, "updatedAt" = now()
        WHERE id = ${primaryId} AND "tenantId" = ${tenantId} RETURNING *
      `);
      await t.execute(sql`DELETE FROM "crmContacts"
        WHERE "tenantId" = ${tenantId} AND id IN (SELECT jsonb_array_elements_text(${dupJson}::jsonb))`);
      await t.execute(sql`
        INSERT INTO "crmActivities" ("tenantId", type, subject, "contactId", "ownerId", "completedAt", metadata)
        VALUES (${tenantId}, 'merge', ${`Merged ${others.length} duplicate(s)`}, ${primaryId}, ${identityId}, now(),
          ${JSON.stringify({ merged: others.map((o) => ({ id: o.id, name: o.name, email: o.email })) })}::jsonb)
      `);
      return rowsOf(upd)[0];
    });
    return c.json(merged);
  } catch (err) {
    return handleRouteError(c, err, 'POST /crm-intel/contacts/merge');
  }
});

// ── Deals: forecast, health, stage moves, lost reasons ───────

async function loadDeals(tenantId: string, pipelineId: string | null, ownerId: string | null) {
  const result = await sharedDb.execute(sql`
    SELECT d.*, COALESCE(d.probability, s.probability) AS probability, s.name AS "stageName", ct.name AS "contactName"
    FROM "crmDeals" d
    LEFT JOIN "dealStages" s ON s.id = d."stageId"
    LEFT JOIN "crmContacts" ct ON ct.id = d."contactId"
    WHERE d."tenantId" = ${tenantId}
      AND (${pipelineId}::text IS NULL OR d."pipelineId" = ${pipelineId})
      AND (${ownerId}::text IS NULL OR d."ownerId" = ${ownerId})
    LIMIT 20000
  `);
  return rowsOf(result) as unknown as Array<DealLike & Row>;
}

crmIntelRouter.get('/forecast', async (c) => {
  try {
    const { tenantId } = c.get('tenantCtx');
    const deals = await loadDeals(tenantId, c.req.query('pipelineId') ?? null, c.req.query('ownerId') ?? null);
    return c.json(buildForecast(deals));
  } catch (err) {
    return handleRouteError(c, err, 'GET /crm-intel/forecast');
  }
});

async function dealActivities(tenantId: string, dealIds: string[]) {
  if (!dealIds.length) return new Map<string, ActivityLike[]>();
  const result = await sharedDb.execute(sql`
    SELECT "dealId", type, "createdAt", "completedAt", "dueAt" FROM "crmActivities"
    WHERE "tenantId" = ${tenantId} AND "dealId" IN (SELECT jsonb_array_elements_text(${JSON.stringify(dealIds)}::jsonb))
  `);
  const by = new Map<string, ActivityLike[]>();
  for (const a of rowsOf(result) as unknown as ActivityLike[]) {
    const k = String(a.dealId);
    by.set(k, [...(by.get(k) ?? []), a]);
  }
  return by;
}

crmIntelRouter.get('/deals/health', async (c) => {
  try {
    const { tenantId } = c.get('tenantCtx');
    const deals = (await loadDeals(tenantId, c.req.query('pipelineId') ?? null, c.req.query('ownerId') ?? null))
      .filter((d) => d.status === 'open');
    const acts = await dealActivities(tenantId, deals.map((d) => d.id));
    const now = Date.now();
    const out = deals
      .map((d) => ({
        ...assessDeal(d, acts.get(d.id), now),
        title: d.title, value: Number(d.value), stageName: d['stageName'], contactName: d['contactName'],
        expectedCloseDate: d.expectedCloseDate, ownerId: d['ownerId'],
      }))
      .sort((a, b) => a.score - b.score || b.value - a.value);
    return c.json(out);
  } catch (err) {
    return handleRouteError(c, err, 'GET /crm-intel/deals/health');
  }
});

crmIntelRouter.get('/deals/:id/health', async (c) => {
  try {
    const { tenantId } = c.get('tenantCtx');
    const id = c.req.param('id');
    const result = await sharedDb.execute(sql`
      SELECT d.*, COALESCE(d.probability, s.probability) AS probability FROM "crmDeals" d LEFT JOIN "dealStages" s ON s.id = d."stageId"
      WHERE d.id = ${id} AND d."tenantId" = ${tenantId}
    `);
    const deal = rowsOf(result)[0] as unknown as DealLike | undefined;
    if (!deal) return c.json({ error: 'Not found' }, 404);
    const acts = await dealActivities(tenantId, [id]);
    return c.json(assessDeal(deal, acts.get(id)));
  } catch (err) {
    return handleRouteError(c, err, 'GET /crm-intel/deals/:id/health');
  }
});

crmIntelRouter.patch('/deals/:id/stage', async (c) => {
  try {
    const { tenantId, identityId } = c.get('tenantCtx');
    const id = c.req.param('id');
    const b = await c.req.json<{ stageId?: string; status?: 'open' | 'won' | 'lost'; lostReason?: string }>();
    if (b.status && !['open', 'won', 'lost'].includes(b.status)) return c.json({ error: 'invalid status' }, 400);
    if (b.status === 'lost' && !b.lostReason) return c.json({ error: 'lostReason is required when marking a deal lost' }, 400);

    const before = rowsOf(await sharedDb.execute(sql`
      SELECT d.id, d."stageId", d.status, d."contactId", s.name AS "stageName"
      FROM "crmDeals" d LEFT JOIN "dealStages" s ON s.id = d."stageId"
      WHERE d.id = ${id} AND d."tenantId" = ${tenantId}
    `))[0];
    if (!before) return c.json({ error: 'Not found' }, 404);

    let stageName: unknown = before['stageName'];
    if (b.stageId) {
      const s = rowsOf(await sharedDb.execute(sql`
        SELECT name FROM "dealStages" WHERE id = ${b.stageId} AND "tenantId" = ${tenantId}
      `))[0];
      if (!s) return c.json({ error: 'Stage not found' }, 404);
      stageName = s['name'];
    }
    const stageChanged = !!b.stageId && b.stageId !== before['stageId'];
    const status = b.status ?? (before['status'] as string);
    const closing = status !== 'open' && before['status'] === 'open';

    const updated = rowsOf(await sharedDb.execute(sql`
      UPDATE "crmDeals" SET
        "stageId" = COALESCE(${b.stageId ?? null}, "stageId"),
        status = ${status},
        "lostReason" = ${status === 'lost' ? (b.lostReason ?? null) : null},
        "stageChangedAt" = CASE WHEN ${stageChanged}::boolean THEN now() ELSE "stageChangedAt" END,
        "closedAt" = CASE WHEN ${status}::text = 'open' THEN NULL WHEN ${closing}::boolean THEN now() ELSE "closedAt" END,
        "updatedAt" = now()
      WHERE id = ${id} AND "tenantId" = ${tenantId}
      RETURNING *
    `))[0];

    if (stageChanged || status !== before['status']) {
      await insertActivity(tenantId, {
        type: 'stage_change',
        subject: status === 'open' ? `Moved to ${String(stageName)}` : `Marked ${status}${b.lostReason ? `: ${b.lostReason}` : ''}`,
        dealId: id,
        contactId: (before['contactId'] as string | null) ?? undefined,
        ownerId: identityId,
        completedAt: new Date().toISOString(),
        metadata: { from: before['stageName'], to: stageName, status, lostReason: b.lostReason },
      });
      if (status === 'won' || status === 'lost') await triggerWorkflow(tenantId, `deal_${status}`, { dealId: id });
    }
    return c.json(updated);
  } catch (err) {
    return handleRouteError(c, err, 'PATCH /crm-intel/deals/:id/stage');
  }
});

crmIntelRouter.get('/lost-reasons', async (c) => {
  try {
    const { tenantId } = c.get('tenantCtx');
    const result = await sharedDb.execute(sql`
      SELECT COALESCE("lostReason", 'Unspecified') AS reason, count(*)::int AS deals, COALESCE(sum(value), 0)::float AS value
      FROM "crmDeals" WHERE "tenantId" = ${tenantId} AND status = 'lost'
      GROUP BY 1 ORDER BY 2 DESC
    `);
    return c.json(rowsOf(result));
  } catch (err) {
    return handleRouteError(c, err, 'GET /crm-intel/lost-reasons');
  }
});

// ── Pipelines and industry presets ────────────────────────────

crmIntelRouter.get('/pipelines', async (c) => {
  try {
    const { tenantId } = c.get('tenantCtx');
    const result = await sharedDb.execute(sql`
      SELECT p.*, COALESCE(json_agg(s ORDER BY s."order") FILTER (WHERE s.id IS NOT NULL), '[]') AS stages
      FROM "crmPipelines" p LEFT JOIN "dealStages" s ON s."pipelineId" = p.id
      WHERE p."tenantId" = ${tenantId}
      GROUP BY p.id ORDER BY p."isDefault" DESC, p."createdAt"
    `);
    return c.json(rowsOf(result));
  } catch (err) {
    return handleRouteError(c, err, 'GET /crm-intel/pipelines');
  }
});

crmIntelRouter.post('/pipelines', async (c) => {
  try {
    const { tenantId } = c.get('tenantCtx');
    const b = await c.req.json<{ name?: string; stages?: Array<{ name: string; probability?: number; color?: string }> }>();
    if (!b.name) return c.json({ error: 'name is required' }, 400);
    const pipeline = await createPipeline(tenantId, b.name, null, (b.stages ?? []).map((s) => ({
      name: s.name, probability: s.probability ?? 0, color: s.color ?? '#6366f1',
    })));
    return c.json(pipeline, 201);
  } catch (err) {
    return handleRouteError(c, err, 'POST /crm-intel/pipelines');
  }
});

async function createPipeline(
  tenantId: string,
  name: string,
  industry: string | null,
  stages: Array<{ name: string; probability: number; color: string }>,
) {
  const hasAny = rowsOf(await sharedDb.execute(sql`SELECT 1 FROM "crmPipelines" WHERE "tenantId" = ${tenantId} LIMIT 1`)).length > 0;
  const p = rowsOf(await sharedDb.execute(sql`
    INSERT INTO "crmPipelines" ("tenantId", name, industry, "isDefault")
    VALUES (${tenantId}, ${name}, ${industry}, ${!hasAny}) RETURNING *
  `))[0]!;
  if (stages.length) {
    await sharedDb.execute(sql`
      INSERT INTO "dealStages" ("tenantId", name, "order", color, probability, "pipelineId")
      SELECT ${tenantId}, x->>'name', (ord - 1)::int, x->>'color', (x->>'probability')::int, ${p['id'] as string}
      FROM jsonb_array_elements(${JSON.stringify(stages)}::jsonb) WITH ORDINALITY AS t(x, ord)
    `);
  }
  return { ...p, stages };
}

crmIntelRouter.get('/industry-presets', (c) => c.json(INDUSTRY_PRESETS));

crmIntelRouter.post('/industry-presets/:key/apply', async (c) => {
  try {
    const { tenantId } = c.get('tenantCtx');
    const preset = getPreset(c.req.param('key'));
    if (!preset) return c.json({ error: 'Unknown industry preset' }, 404);
    const pipeline = await createPipeline(tenantId, preset.pipeline, preset.key, preset.stages);
    const fields = [
      ...preset.dealFields.map((f, i) => ({ ...f, entityType: 'deal', sortOrder: i })),
      ...preset.contactFields.map((f, i) => ({ ...f, entityType: 'contact', sortOrder: i })),
    ];
    if (fields.length) {
      await sharedDb.execute(sql`
        INSERT INTO "customFieldDefs" ("tenantId", "entityType", name, label, type, options, "sortOrder")
        SELECT ${tenantId}, x->>'entityType', x->>'name', x->>'label', x->>'type',
          CASE WHEN x ? 'options' THEN ARRAY(SELECT jsonb_array_elements_text(x->'options')) ELSE NULL END,
          (x->>'sortOrder')::int
        FROM jsonb_array_elements(${JSON.stringify(fields)}::jsonb) x
        ON CONFLICT ("tenantId", "entityType", name) DO NOTHING
      `);
    }
    return c.json({ pipeline, customFields: fields.length, lostReasons: preset.lostReasons }, 201);
  } catch (err) {
    return handleRouteError(c, err, 'POST /crm-intel/industry-presets/:key/apply');
  }
});

// ── Web-to-lead forms (management) ────────────────────────────

/** The form's public address, for embedding on another site. */
const withFormUrl = (r: Record<string, unknown>) => ({ ...r, url: `${publicBase()}/forms/${String(r['publicKey'])}` });

crmIntelRouter.get('/forms', async (c) => {
  try {
    const { tenantId } = c.get('tenantCtx');
    const result = await sharedDb.execute(sql`
      SELECT * FROM "crmWebForms" WHERE "tenantId" = ${tenantId} ORDER BY "createdAt" DESC
    `);
    return c.json(rowsOf(result).map(withFormUrl));
  } catch (err) {
    return handleRouteError(c, err, 'GET /crm-intel/forms');
  }
});

interface FormBody {
  name?: string;
  fields?: string[];
  tags?: string[];
  ownerIds?: string[];
  redirectUrl?: string;
  createDeal?: boolean;
  active?: boolean;
}

crmIntelRouter.post('/forms', async (c) => {
  try {
    const { tenantId } = c.get('tenantCtx');
    const b = await c.req.json<FormBody>();
    if (!b.name) return c.json({ error: 'name is required' }, 400);
    const fields = b.fields?.length ? b.fields : ['name', 'email', 'phone', 'company', 'message'];
    if (!fields.includes('email') && !fields.includes('phone')) {
      return c.json({ error: 'a form must collect email or phone' }, 400);
    }
    const result = await sharedDb.execute(sql`
      INSERT INTO "crmWebForms" ("tenantId", name, fields, tags, "ownerIds", "redirectUrl", "createDeal")
      VALUES (${tenantId}, ${b.name}, ${JSON.stringify(fields)}::jsonb, ${JSON.stringify(b.tags ?? [])}::jsonb,
        ${JSON.stringify(b.ownerIds ?? [])}::jsonb, ${b.redirectUrl ?? null}, ${b.createDeal ?? false})
      RETURNING *
    `);
    return c.json(withFormUrl(rowsOf(result)[0]!), 201);
  } catch (err) {
    return handleRouteError(c, err, 'POST /crm-intel/forms');
  }
});

crmIntelRouter.patch('/forms/:id', async (c) => {
  try {
    const { tenantId } = c.get('tenantCtx');
    const b = await c.req.json<FormBody>();
    const result = await sharedDb.execute(sql`
      UPDATE "crmWebForms" SET
        name = COALESCE(${b.name ?? null}, name),
        fields = COALESCE(${b.fields ? JSON.stringify(b.fields) : null}::jsonb, fields),
        tags = COALESCE(${b.tags ? JSON.stringify(b.tags) : null}::jsonb, tags),
        "ownerIds" = COALESCE(${b.ownerIds ? JSON.stringify(b.ownerIds) : null}::jsonb, "ownerIds"),
        "redirectUrl" = COALESCE(${b.redirectUrl ?? null}, "redirectUrl"),
        "createDeal" = COALESCE(${b.createDeal ?? null}, "createDeal"),
        active = COALESCE(${b.active ?? null}, active)
      WHERE id = ${c.req.param('id')} AND "tenantId" = ${tenantId}
      RETURNING *
    `);
    const row = rowsOf(result)[0];
    if (!row) return c.json({ error: 'Not found' }, 404);
    return c.json(row);
  } catch (err) {
    return handleRouteError(c, err, 'PATCH /crm-intel/forms/:id');
  }
});

crmIntelRouter.delete('/forms/:id', async (c) => {
  try {
    const { tenantId } = c.get('tenantCtx');
    const result = await sharedDb.execute(sql`
      DELETE FROM "crmWebForms" WHERE id = ${c.req.param('id')} AND "tenantId" = ${tenantId} RETURNING id
    `);
    if (!rowsOf(result)[0]) return c.json({ error: 'Not found' }, 404);
    return c.json({ ok: true });
  } catch (err) {
    return handleRouteError(c, err, 'DELETE /crm-intel/forms/:id');
  }
});

// ── Web-to-lead forms (public, no session) ────────────────────

export const publicFormsRouter = new Hono();

const escapeHtml = (s: string) =>
  s.replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]!);

const FIELD_LABELS: Record<string, string> = {
  name: 'Name', email: 'Email', phone: 'Phone', company: 'Company', title: 'Job title', message: 'Message',
};

async function loadForm(publicKey: string) {
  const r = await sharedDb.execute(sql`SELECT * FROM "crmWebForms" WHERE "publicKey" = ${publicKey} AND active = true`);
  return rowsOf(r)[0];
}

// One-click unsubscribe from sequence emails. The signature binds the link to
// one contact, so it cannot be used to opt out anyone else.
publicFormsRouter.get('/u/:contactId/:sig', async (c) => {
  const contactId = c.req.param('contactId');
  if (!verifyUnsubscribe(contactId, c.req.param('sig'))) return c.text('This unsubscribe link is invalid.', 400);
  const contact = rowsOf(await sharedDb.execute(sql`
    UPDATE "crmContacts" SET "doNotContact" = true, "updatedAt" = now() WHERE id = ${contactId} RETURNING id, "tenantId", "doNotContact"
  `))[0];
  if (contact) {
    const tenantId = String(contact['tenantId']);
    await sharedDb.execute(sql`
      UPDATE "crmSequenceEnrollments" SET status = 'stopped', "stoppedReason" = 'do_not_contact', "nextRunAt" = NULL,
        "finishedAt" = now(), "updatedAt" = now()
      WHERE "tenantId" = ${tenantId} AND "contactId" = ${contactId} AND status IN ('active', 'paused')
    `);
    await insertActivity(tenantId, {
      type: 'note', subject: 'Unsubscribed from emails', contactId, completedAt: new Date().toISOString(),
      metadata: { direction: 'inbound', unsubscribe: true },
    });
  }
  return c.html('<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Unsubscribed</title></head><body style="font-family:system-ui,sans-serif;padding:32px;text-align:center"><h1 style="font-size:20px">You have been unsubscribed</h1><p>You will not receive further emails from this sender.</p></body></html>');
});

// Embeddable form (iframe src). Plain HTML so it works on any website builder.
publicFormsRouter.get('/:publicKey', async (c) => {
  const form = await loadForm(c.req.param('publicKey'));
  if (!form) return c.text('Form not found', 404);
  const fields = (form['fields'] as string[]) ?? [];
  const inputs = fields
    .map((f) => {
      const label = escapeHtml(FIELD_LABELS[f] ?? f);
      const name = escapeHtml(f);
      const control = f === 'message'
        ? `<textarea name="${name}" rows="4"></textarea>`
        : `<input name="${name}" type="${f === 'email' ? 'email' : f === 'phone' ? 'tel' : 'text'}"${f === 'name' ? ' required' : ''}>`;
      return `<label>${label}${control}</label>`;
    })
    .join('');
  return c.html(`<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(String(form['name']))}</title>
<style>body{font-family:system-ui,sans-serif;margin:0;padding:16px;color:#111}form{display:grid;gap:12px;max-width:480px}
label{display:grid;gap:4px;font-size:14px}input,textarea{font:inherit;padding:8px;border:1px solid #ccc;border-radius:6px}
button{font:inherit;padding:10px;border:0;border-radius:6px;background:#4f46e5;color:#fff;cursor:pointer}.hp{position:absolute;left:-9999px}</style>
</head><body><form method="post">${inputs}<input class="hp" name="_hp" tabindex="-1" autocomplete="off"><button type="submit">Submit</button></form></body></html>`);
});

publicFormsRouter.post('/:publicKey', async (c) => {
  try {
    const form = await loadForm(c.req.param('publicKey'));
    if (!form) return c.json({ error: 'Form not found' }, 404);
    const tenantId = String(form['tenantId']);

    const ct = c.req.header('content-type') ?? '';
    const raw: Record<string, unknown> = ct.includes('application/json')
      ? await c.req.json()
      : Object.fromEntries(Object.entries(await c.req.parseBody()).map(([k, v]) => [k, typeof v === 'string' ? v : '']));

    const done = () => {
      const redirect = form['redirectUrl'] as string | null;
      return redirect && !ct.includes('application/json') ? c.redirect(redirect, 303) : c.json({ ok: true });
    };
    // Honeypot: bots fill hidden fields. Pretend success, store nothing.
    if (typeof raw['_hp'] === 'string' && raw['_hp'].trim()) return done();

    const allowed = new Set((form['fields'] as string[]) ?? []);
    const data: Record<string, string> = {};
    for (const [k, v] of Object.entries(raw)) {
      if (allowed.has(k) && typeof v === 'string') data[k] = v.trim().slice(0, 5000);
    }
    const email = data['email']?.toLowerCase() || null;
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return c.json({ error: 'Invalid email' }, 400);
    if (!email && !data['phone']) return c.json({ error: 'email or phone is required' }, 400);
    const name = data['name'] || email || data['phone']!;

    const existing = email
      ? rowsOf(await sharedDb.execute(sql`
          SELECT id, "ownerId" FROM "crmContacts" WHERE "tenantId" = ${tenantId} AND lower(email) = ${email} LIMIT 1
        `))[0]
      : undefined;

    let contactId: string;
    let ownerId = (existing?.['ownerId'] as string | null) ?? null;
    if (existing) {
      contactId = String(existing['id']);
    } else {
      const rr = nextRoundRobin(form['ownerIds'], Number(form['rrIndex'] ?? 0));
      ownerId = rr.ownerId;
      const ins = rowsOf(await sharedDb.execute(sql`
        INSERT INTO "crmContacts" ("tenantId", name, email, phone, company, title, tags, "ownerId", source, "lifecycleStage")
        VALUES (${tenantId}, ${name}, ${email}, ${data['phone'] ?? null}, ${data['company'] ?? null}, ${data['title'] ?? null},
          ${JSON.stringify(form['tags'] ?? [])}::jsonb, ${ownerId}, 'web_form', 'lead')
        RETURNING id
      `))[0]!;
      contactId = String(ins['id']);
      await sharedDb.execute(sql`UPDATE "crmWebForms" SET "rrIndex" = ${rr.nextIndex} WHERE id = ${form['id'] as string}`);
      // Forms without their own owner pool fall back to the tenant's assignment rules.
      if (!ownerId) ownerId = await autoAssign(tenantId, contactId);
    }
    await sharedDb.execute(sql`UPDATE "crmWebForms" SET submissions = submissions + 1 WHERE id = ${form['id'] as string}`);

    let dealId: string | undefined;
    if (form['createDeal']) {
      const deal = rowsOf(await sharedDb.execute(sql`
        INSERT INTO "crmDeals" ("tenantId", title, "contactId", "ownerId", "stageId", "pipelineId")
        SELECT ${tenantId}, ${`${data['company'] || name}: ${String(form['name'])}`}, ${contactId}, ${ownerId}, s.id, s."pipelineId"
        FROM (SELECT NULL) x
        LEFT JOIN LATERAL (
          SELECT ds.id, ds."pipelineId" FROM "dealStages" ds
          LEFT JOIN "crmPipelines" p ON p.id = ds."pipelineId"
          WHERE ds."tenantId" = ${tenantId}
          ORDER BY p."isDefault" DESC NULLS LAST, ds."order" ASC LIMIT 1
        ) s ON true
        RETURNING id
      `))[0];
      dealId = deal ? String(deal['id']) : undefined;
    }

    await insertActivity(tenantId, {
      type: 'form_submission',
      subject: `Submitted ${String(form['name'])}`,
      body: data['message'],
      contactId,
      dealId,
      ownerId: ownerId ?? undefined,
      completedAt: new Date().toISOString(),
      metadata: { formId: form['id'], fields: data },
    });
    await triggerWorkflow(tenantId, 'web_form_submitted', { formId: form['id'], contactId, dealId, isNew: !existing });
    return done();
  } catch (err) {
    return handleRouteError(c, err, 'POST /forms/:publicKey');
  }
});
