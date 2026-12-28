// Sales sequences API (/api/v1/crm-sequences): build multi-step cadences,
// enroll contacts, monitor performance and control enrollments. Steps are
// executed by lib/sequence-runner.ts on a 5 minute schedule.

import { Hono, type Context } from 'hono';
import { sql } from 'drizzle-orm';
import { sharedDb } from '../shared.js';
import type { TenantContext } from '../middleware/tenant-context.js';
import { handleRouteError } from '../lib/api-error.js';
import { validateSteps, normalizeWindow, scheduleNext, type StepInput } from '../lib/sequences.js';
import { runDueEnrollments } from '../lib/sequence-runner.js';

export const crmSequencesRouter = new Hono<{ Variables: TenantContext }>();

type Row = Record<string, unknown>;
type C = Context<{ Variables: TenantContext }>;
const rowsOf = (r: unknown): Row[] => ((r as { rows?: Row[] }).rows ?? (r as Row[])) ?? [];

const wrap = (label: string, fn: (c: C) => Promise<Response>) => async (c: C) => {
  try {
    return await fn(c);
  } catch (err) {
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

// ── Starter templates ─────────────────────────────────────────

export interface SequenceTemplate {
  key: string;
  name: string;
  description: string;
  steps: StepInput[];
}

export const SEQUENCE_TEMPLATES: SequenceTemplate[] = [
  {
    key: 'inbound_followup',
    name: 'Inbound lead follow-up',
    description: 'Fast response to form fills and demo requests, mixing email, WhatsApp and a call.',
    steps: [
      { type: 'email', delayDays: 0, subject: 'Thanks for reaching out, {{first_name | there}}', body: 'Hi {{first_name | there}},\n\nThanks for getting in touch. What prompted you to look for a solution now?\n\nIf it is easier, pick a time for a quick call and I will walk you through it.\n\n{{sender_name}}' },
      { type: 'call', delayDays: 1, subject: 'Call {{name}} about their inquiry' },
      { type: 'whatsapp', delayDays: 2, body: 'Hi {{first_name | there}}, {{sender_name}} here. Just checking you saw my email. Happy to answer any questions here too.' },
      { type: 'email', delayDays: 4, subject: 'Still interested?', body: 'Hi {{first_name | there}},\n\nI do not want to crowd your inbox. Should I close this out, or is there a better time to connect?\n\n{{sender_name}}' },
    ],
  },
  {
    key: 'cold_outreach',
    name: 'Cold outreach (B2B)',
    description: 'Five-touch outbound cadence over two weeks for new accounts.',
    steps: [
      { type: 'email', delayDays: 0, subject: 'Quick question about {{company | your team}}', body: 'Hi {{first_name | there}},\n\nI work with teams like {{company | yours}} on [problem]. Is that on your radar this quarter?\n\n{{sender_name}}' },
      { type: 'email', delayDays: 3, subject: 'Re: Quick question about {{company | your team}}', body: 'Hi {{first_name | there}}, bumping this in case it got buried. Worth a 15 minute chat?' },
      { type: 'call', delayDays: 2, subject: 'Call {{name}} at {{company}}' },
      { type: 'email', delayDays: 4, subject: 'A resource for {{company | you}}', body: 'Hi {{first_name | there}},\n\nSharing a short case study from a similar team. Happy to walk through it if useful.\n\n{{sender_name}}' },
      { type: 'email', delayDays: 5, subject: 'Closing the loop', body: 'Hi {{first_name | there}}, I will stop reaching out for now. If timing changes, just reply to this email.' },
    ],
  },
  {
    key: 'post_demo',
    name: 'Post-demo follow-up',
    description: 'Keep momentum after a demo or proposal.',
    steps: [
      { type: 'email', delayDays: 0, subject: 'Recap and next steps', body: 'Hi {{first_name | there}},\n\nThanks for your time today. As promised, here is a short recap and the next steps we agreed.\n\n{{sender_name}}' },
      { type: 'task', delayDays: 2, subject: 'Check whether {{name}} has reviewed the proposal' },
      { type: 'email', delayDays: 3, subject: 'Any questions on the proposal?', body: 'Hi {{first_name | there}}, any questions from your team I can help with?' },
    ],
  },
  {
    key: 're_engage',
    name: 'Re-engage cold leads',
    description: 'Wake up leads that went quiet.',
    steps: [
      { type: 'email', delayDays: 0, subject: 'Is this still a priority?', body: 'Hi {{first_name | there}},\n\nWe spoke a while back. Is improving this still a priority for {{company | your team}}?\n\n{{sender_name}}' },
      { type: 'whatsapp', delayDays: 5, body: 'Hi {{first_name | there}}, {{sender_name}} here. Anything changed on your side? Happy to help if the timing is better now.' },
    ],
  },
  {
    key: 'renewal',
    name: 'Renewal and upsell',
    description: 'Start renewal conversations 60 days out.',
    steps: [
      { type: 'email', delayDays: 0, subject: 'Your renewal is coming up', body: 'Hi {{first_name | there}},\n\nYour renewal is coming up. Could we book 20 minutes to review how things are going and plan the next year?\n\n{{sender_name}}' },
      { type: 'call', delayDays: 7, subject: 'Renewal check-in call with {{name}}' },
      { type: 'email', delayDays: 14, subject: 'Renewal details', body: 'Hi {{first_name | there}}, sharing the renewal details. Reply with any changes you would like.' },
    ],
  },
  {
    key: 'real_estate_showing',
    name: 'Real estate: after a showing',
    description: 'Follow up with buyers after a property viewing.',
    steps: [
      { type: 'whatsapp', delayDays: 0, body: 'Hi {{first_name | there}}, thanks for coming to the viewing today. What did you think of the property?' },
      { type: 'email', delayDays: 2, subject: 'Similar homes you may like', body: 'Hi {{first_name | there}},\n\nBased on what you liked, here are a few similar listings. Want to book viewings this week?\n\n{{sender_name}}' },
      { type: 'call', delayDays: 3, subject: 'Call {{name}} about next viewings or an offer' },
    ],
  },
  {
    key: 'clinic_consult',
    name: 'Clinic: consultation follow-up',
    description: 'Convert consultations into booked treatments.',
    steps: [
      { type: 'whatsapp', delayDays: 0, body: 'Hi {{first_name | there}}, thank you for visiting us today. Reply here if you have any questions about your treatment plan.' },
      { type: 'call', delayDays: 2, subject: 'Call {{name}} to schedule treatment' },
      { type: 'email', delayDays: 5, subject: 'Your treatment plan', body: 'Hi {{first_name | there}},\n\nA reminder of your recommended treatment plan. Reply or call us to book a time that suits you.\n\n{{sender_name}}' },
    ],
  },
  {
    key: 'quote_followup',
    name: 'Quote or estimate follow-up',
    description: 'For trades, manufacturing and services after sending a quote.',
    steps: [
      { type: 'email', delayDays: 1, subject: 'Your quote', body: 'Hi {{first_name | there}},\n\nJust checking you received our quote. Happy to adjust scope or timing if needed.\n\n{{sender_name}}' },
      { type: 'call', delayDays: 2, subject: 'Call {{name}} about the quote' },
      { type: 'whatsapp', delayDays: 4, body: 'Hi {{first_name | there}}, any decision on the quote? We can hold the price until the end of the month.' },
    ],
  },
];

crmSequencesRouter.get('/templates', (c) => c.json(SEQUENCE_TEMPLATES));

// ── Sequences ─────────────────────────────────────────────────

const STATS = sql`
  (SELECT count(*) FROM "crmSequenceSteps" st WHERE st."sequenceId" = s.id)::int AS "stepCount",
  (SELECT count(*) FROM "crmSequenceEnrollments" e WHERE e."sequenceId" = s.id)::int AS enrolled,
  (SELECT count(*) FROM "crmSequenceEnrollments" e WHERE e."sequenceId" = s.id AND e.status = 'active')::int AS "activeEnrollments",
  (SELECT count(*) FROM "crmSequenceEnrollments" e WHERE e."sequenceId" = s.id AND e.status = 'completed')::int AS completed,
  (SELECT count(*) FROM "crmSequenceEnrollments" e WHERE e."sequenceId" = s.id AND e."stoppedReason" = 'replied')::int AS replied,
  (SELECT count(*) FROM "crmSequenceEnrollments" e WHERE e."sequenceId" = s.id AND e."stoppedReason" = 'meeting_booked')::int AS meetings,
  (SELECT count(*) FROM "crmSequenceEnrollments" e WHERE e."sequenceId" = s.id AND e."stoppedReason" = 'do_not_contact')::int AS unsubscribed
`;

function withRates(r: Row): Row {
  const enrolled = Number(r['enrolled'] ?? 0);
  const replied = Number(r['replied'] ?? 0) + Number(r['meetings'] ?? 0);
  return { ...r, replyRate: enrolled ? Math.round((replied / enrolled) * 1000) / 10 : null };
}

crmSequencesRouter.get('/', wrap('GET /crm-sequences', async (c) => {
  const { tenantId } = c.get('tenantCtx');
  const result = await sharedDb.execute(sql`
    SELECT s.*, ${STATS} FROM "crmSequences" s WHERE s."tenantId" = ${tenantId} ORDER BY s."createdAt" DESC
  `);
  return c.json(rowsOf(result).map(withRates));
}));

interface SeqBody {
  name?: string;
  description?: string;
  active?: boolean;
  stopOnReply?: boolean;
  stopOnMeeting?: boolean;
  sendWindow?: unknown;
  steps?: StepInput[];
  templateKey?: string;
}

async function writeSteps(tenantId: string, sequenceId: string, steps: StepInput[]) {
  await sharedDb.execute(sql`DELETE FROM "crmSequenceSteps" WHERE "sequenceId" = ${sequenceId} AND "tenantId" = ${tenantId}`);
  const payload = steps.map((s, i) => ({
    position: i, type: s.type, delayDays: s.delayDays ?? 0, subject: s.subject ?? null, body: s.body ?? null,
  }));
  await sharedDb.execute(sql`
    INSERT INTO "crmSequenceSteps" ("tenantId", "sequenceId", position, type, "delayDays", subject, body)
    SELECT ${tenantId}, ${sequenceId}, (x->>'position')::int, x->>'type', (x->>'delayDays')::numeric, x->>'subject', x->>'body'
    FROM jsonb_array_elements(${JSON.stringify(payload)}::jsonb) x
  `);
}

async function getSequence(tenantId: string, id: string) {
  const seq = rowsOf(await sharedDb.execute(sql`
    SELECT s.*, ${STATS} FROM "crmSequences" s WHERE s."tenantId" = ${tenantId} AND s.id = ${id}
  `))[0];
  if (!seq) return null;
  const steps = rowsOf(await sharedDb.execute(sql`
    SELECT * FROM "crmSequenceSteps" WHERE "sequenceId" = ${id} ORDER BY position
  `)).map((s) => ({ ...s, delayDays: Number(s['delayDays']) }));
  return { ...withRates(seq), steps } as Row & { steps: Row[] };
}

crmSequencesRouter.post('/', wrap('POST /crm-sequences', async (c) => {
  const { tenantId, identityId } = c.get('tenantCtx');
  const b = (await body(c)) as SeqBody;
  const tpl = b.templateKey ? SEQUENCE_TEMPLATES.find((t) => t.key === b.templateKey) : undefined;
  if (b.templateKey && !tpl) return c.json({ error: 'Unknown template' }, 404);
  const name = b.name?.trim() || tpl?.name;
  const steps = b.steps ?? tpl?.steps;
  if (!name) return c.json({ error: 'name is required' }, 400);
  const err = validateSteps(steps);
  if (err) return c.json({ error: err }, 400);
  const row = rowsOf(await sharedDb.execute(sql`
    INSERT INTO "crmSequences" ("tenantId", name, description, "stopOnReply", "stopOnMeeting", "sendWindow", "createdBy")
    VALUES (${tenantId}, ${name}, ${b.description ?? tpl?.description ?? null}, ${b.stopOnReply ?? true}, ${b.stopOnMeeting ?? true},
      ${JSON.stringify(normalizeWindow(b.sendWindow))}::jsonb, ${identityId})
    RETURNING id
  `))[0]!;
  await writeSteps(tenantId, String(row['id']), steps!);
  return c.json(await getSequence(tenantId, String(row['id'])), 201);
}));

crmSequencesRouter.get('/:id', wrap('GET /crm-sequences/:id', async (c) => {
  const { tenantId } = c.get('tenantCtx');
  const seq = await getSequence(tenantId, c.req.param('id')!);
  return seq ? c.json(seq) : c.json({ error: 'Not found' }, 404);
}));

const update = wrap('PATCH /crm-sequences/:id', async (c) => {
  const { tenantId } = c.get('tenantCtx');
  const id = c.req.param('id')!;
  const b = (await body(c)) as SeqBody;
  if (b.steps !== undefined) {
    const err = validateSteps(b.steps);
    if (err) return c.json({ error: err }, 400);
  }
  if (b.name !== undefined && !b.name.trim()) return c.json({ error: 'name cannot be empty' }, 400);
  const r = rowsOf(await sharedDb.execute(sql`
    UPDATE "crmSequences" SET
      name = COALESCE(${b.name?.trim() ?? null}, name),
      description = COALESCE(${b.description ?? null}, description),
      active = COALESCE(${b.active ?? null}::boolean, active),
      "stopOnReply" = COALESCE(${b.stopOnReply ?? null}::boolean, "stopOnReply"),
      "stopOnMeeting" = COALESCE(${b.stopOnMeeting ?? null}::boolean, "stopOnMeeting"),
      "sendWindow" = COALESCE(${b.sendWindow !== undefined ? JSON.stringify(normalizeWindow(b.sendWindow)) : null}::jsonb, "sendWindow"),
      "updatedAt" = now()
    WHERE id = ${id} AND "tenantId" = ${tenantId}
    RETURNING id
  `))[0];
  if (!r) return c.json({ error: 'Not found' }, 404);
  // Active enrollments keep their position; a shorter sequence completes them on the next run.
  if (b.steps) await writeSteps(tenantId, id, b.steps);
  return c.json(await getSequence(tenantId, id));
});
crmSequencesRouter.patch('/:id', update);
crmSequencesRouter.put('/:id', update);

crmSequencesRouter.delete('/:id', wrap('DELETE /crm-sequences/:id', async (c) => {
  const { tenantId } = c.get('tenantCtx');
  const r = await sharedDb.execute(sql`
    DELETE FROM "crmSequences" WHERE id = ${c.req.param('id')!} AND "tenantId" = ${tenantId} RETURNING id
  `);
  return rowsOf(r)[0] ? c.json({ ok: true }) : c.json({ error: 'Not found' }, 404);
}));

// ── Enrollment ────────────────────────────────────────────────

crmSequencesRouter.post('/:id/enroll', wrap('POST /crm-sequences/:id/enroll', async (c) => {
  const { tenantId, identityId } = c.get('tenantCtx');
  const id = c.req.param('id')!;
  const b = await body(c);
  const contactIds = Array.isArray(b['contactIds']) ? [...new Set((b['contactIds'] as unknown[]).map(String))] : [];
  if (!contactIds.length) return c.json({ error: 'contactIds is required' }, 400);
  if (contactIds.length > 1000) return c.json({ error: 'enroll at most 1000 contacts at a time' }, 400);
  const seq = await getSequence(tenantId, id);
  if (!seq) return c.json({ error: 'Sequence not found' }, 404);
  if (!seq['active']) return c.json({ error: 'Sequence is paused. Activate it before enrolling.' }, 409);

  const steps = seq.steps as Row[];
  const needsEmail = steps.some((s) => s['type'] === 'email');
  const needsPhone = steps.some((s) => s['type'] === 'whatsapp' || s['type'] === 'sms');
  const contacts = rowsOf(await sharedDb.execute(sql`
    SELECT c.id, c.email, c.phone, c."ownerId",
      (c."doNotContact" OR (${needsEmail}::boolean AND EXISTS (SELECT 1 FROM "crmEmailOptOuts" o WHERE o."tenantId" = c."tenantId" AND o.email = lower(c.email)))) AS "doNotContact",
      EXISTS (SELECT 1 FROM "crmSequenceEnrollments" e WHERE e."sequenceId" = ${id} AND e."contactId" = c.id AND e.status IN ('active', 'paused')) AS enrolled
    FROM "crmContacts" c
    WHERE c."tenantId" = ${tenantId} AND c.id IN (SELECT jsonb_array_elements_text(${JSON.stringify(contactIds)}::jsonb))
  `));
  const byId = new Map(contacts.map((x) => [String(x['id']), x]));
  const skipped: Array<{ contactId: string; reason: string }> = [];
  const toEnroll: Row[] = [];
  for (const cid of contactIds) {
    const x = byId.get(cid);
    if (!x) skipped.push({ contactId: cid, reason: 'not_found' });
    else if (x['doNotContact']) skipped.push({ contactId: cid, reason: 'do_not_contact' });
    else if (x['enrolled']) skipped.push({ contactId: cid, reason: 'already_enrolled' });
    else if (needsEmail && !x['email']) skipped.push({ contactId: cid, reason: 'missing_email' });
    else if (needsPhone && !x['phone']) skipped.push({ contactId: cid, reason: 'missing_phone' });
    else toEnroll.push(x);
  }

  if (toEnroll.length) {
    const firstAt = scheduleNext(new Date(), Number(steps[0]?.['delayDays'] ?? 0), normalizeWindow(seq['sendWindow']));
    const ownerOverride = typeof b['ownerId'] === 'string' ? b['ownerId'] : null;
    const payload = toEnroll.map((x) => ({ contactId: x['id'], ownerId: ownerOverride ?? x['ownerId'] ?? identityId }));
    await sharedDb.execute(sql`
      INSERT INTO "crmSequenceEnrollments" ("tenantId", "sequenceId", "contactId", "dealId", "ownerId", "nextRunAt")
      SELECT ${tenantId}, ${id}, x->>'contactId', ${typeof b['dealId'] === 'string' ? b['dealId'] : null}, x->>'ownerId', ${firstAt.toISOString()}::timestamptz
      FROM jsonb_array_elements(${JSON.stringify(payload)}::jsonb) x
      ON CONFLICT ("sequenceId", "contactId") WHERE status IN ('active', 'paused') DO NOTHING
    `);
  }
  return c.json({ enrolled: toEnroll.length, skipped }, 201);
}));

crmSequencesRouter.get('/:id/enrollments', wrap('GET /crm-sequences/:id/enrollments', async (c) => {
  const { tenantId } = c.get('tenantCtx');
  const status = c.req.query('status') ?? null;
  const result = await sharedDb.execute(sql`
    SELECT e.*, ct.name AS "contactName", ct.email AS "contactEmail", ct.company AS "contactCompany"
    FROM "crmSequenceEnrollments" e JOIN "crmContacts" ct ON ct.id = e."contactId"
    WHERE e."tenantId" = ${tenantId} AND e."sequenceId" = ${c.req.param('id')!}
      AND (${status}::text IS NULL OR e.status = ${status})
    ORDER BY e."enrolledAt" DESC LIMIT 500
  `);
  return c.json(rowsOf(result));
}));

// Enrollments for one contact (shown on the contact page).
crmSequencesRouter.get('/contacts/:contactId/enrollments', wrap('GET /crm-sequences/contacts/:id/enrollments', async (c) => {
  const { tenantId } = c.get('tenantCtx');
  const result = await sharedDb.execute(sql`
    SELECT e.*, s.name AS "sequenceName" FROM "crmSequenceEnrollments" e JOIN "crmSequences" s ON s.id = e."sequenceId"
    WHERE e."tenantId" = ${tenantId} AND e."contactId" = ${c.req.param('contactId')!}
    ORDER BY e."enrolledAt" DESC
  `);
  return c.json(rowsOf(result));
}));

crmSequencesRouter.post('/enrollments/:eid/:action', wrap('POST /crm-sequences/enrollments/:eid/:action', async (c) => {
  const { tenantId } = c.get('tenantCtx');
  const eid = c.req.param('eid')!;
  const action = c.req.param('action');
  let q;
  if (action === 'pause') {
    q = sql`UPDATE "crmSequenceEnrollments" SET status = 'paused', "updatedAt" = now()
      WHERE id = ${eid} AND "tenantId" = ${tenantId} AND status = 'active' RETURNING *`;
  } else if (action === 'resume') {
    // Resume immediately if the step was due while paused.
    q = sql`UPDATE "crmSequenceEnrollments" SET status = 'active', "nextRunAt" = GREATEST(COALESCE("nextRunAt", now()), now()), "updatedAt" = now()
      WHERE id = ${eid} AND "tenantId" = ${tenantId} AND status = 'paused' RETURNING *`;
  } else if (action === 'stop') {
    q = sql`UPDATE "crmSequenceEnrollments" SET status = 'stopped', "stoppedReason" = 'manual', "nextRunAt" = NULL, "finishedAt" = now(), "updatedAt" = now()
      WHERE id = ${eid} AND "tenantId" = ${tenantId} AND status IN ('active', 'paused') RETURNING *`;
  } else {
    return c.json({ error: 'action must be pause, resume or stop' }, 400);
  }
  const row = rowsOf(await sharedDb.execute(q))[0];
  return row ? c.json(row) : c.json({ error: 'Not found or not in a state that allows this' }, 404);
}));

// Run due steps for this tenant now (the scheduler also runs every 5 minutes).
crmSequencesRouter.post('/run', wrap('POST /crm-sequences/run', async (c) => {
  const { tenantId } = c.get('tenantCtx');
  return c.json(await runDueEnrollments({ tenantId }));
}));
