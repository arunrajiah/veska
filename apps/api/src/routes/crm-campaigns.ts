/** Segments, email campaigns and the opt-out list (/api/v1/crm-campaigns). */
import { Hono, type Context } from 'hono';
import { zValidator } from '@hono/zod-validator';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { sharedDb } from '../shared.js';
import type { TenantContext } from '../middleware/tenant-context.js';
import { handleRouteError } from '../lib/api-error.js';
import { buildMail, type SurveyBlock } from '../lib/campaign-mail.js';
import { CampaignError, draftCampaign, launch, mailSettings, problemWith, publicAddressReady, rowsOf, type Row } from '../lib/campaigns.js';
import { optOut } from '../lib/opt-outs.js';
import { companyName } from '../lib/company.js';
import { AiUnavailableError } from '../lib/crm-ai.js';
import { audienceCount, contactsFrom, ruleSet, rulesFromText, validEmail, type RuleSet } from '../lib/segments.js';
import { sendEmail } from '../workers/email-worker.js';

type Vars = { Variables: TenantContext };
type C = Context<Vars>;
export const crmCampaignsRouter = new Hono<Vars>();
const who = (c: C) => c.get('tenantCtx') as { tenantId: string; identityId: string };

async function guarded(c: C, label: string, fn: () => Promise<Response>): Promise<Response> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof CampaignError) return c.json({ error: err.message }, err.status);
    if (err instanceof AiUnavailableError) return c.json({ error: err.message }, 503);
    return handleRouteError(c, err, label);
  }
}
const valid = <T extends z.ZodTypeAny>(schema: T) => zValidator('json', schema, (r, c) => {
  if (!r.success) return c.json({ error: r.error.issues[0]?.message ?? 'Check what you entered' }, 400);
  return undefined;
});

// ── Segments ──────────────────────────────────────────────────

const segment = z.object({ name: z.string().trim().min(1, 'Give the segment a name').max(100) }).and(ruleSet);
const rulesOf = (s: Row): RuleSet | null => ruleSet.safeParse(s).data ?? null;

crmCampaignsRouter.get('/segments', (c) => guarded(c, 'GET /crm-campaigns/segments', async () => {
  const { tenantId } = who(c);
  const rows = rowsOf(await sharedDb.execute(sql`SELECT id, name, match, rules, "updatedAt" FROM "crmSegments" WHERE "tenantId" = ${tenantId} ORDER BY name LIMIT 200`));
  return c.json({ segments: await Promise.all(rows.map(async (s) => ({ ...s, counts: rulesOf(s) ? await audienceCount(tenantId, rulesOf(s)) : null }))) });
}));

crmCampaignsRouter.post('/segments/preview', valid(ruleSet), (c) => guarded(c, 'POST /crm-campaigns/segments/preview', async () => {
  const { tenantId } = who(c);
  const rules = c.req.valid('json');
  const [counts, sample] = await Promise.all([
    audienceCount(tenantId, rules),
    sharedDb.execute(sql`SELECT c.id, c.name, c.email, COALESCE(co.name, c.company) AS company ${contactsFrom(tenantId, rules)} ORDER BY c."updatedAt" DESC LIMIT 10`),
  ]);
  return c.json({ counts, sample: rowsOf(sample) });
}));

crmCampaignsRouter.post('/segments/from-text', valid(z.object({ text: z.string().trim().min(3, 'Describe who you want to reach').max(1000) })), (c) => guarded(c, 'POST /crm-campaigns/segments/from-text', async () => {
  const { tenantId } = who(c);
  const rules = await rulesFromText(tenantId, c.req.valid('json').text);
  if (!rules) return c.json({ error: 'The AI could not turn this into rules. Try other words, or add the rules by hand.' }, 422);
  return c.json({ ...rules, counts: await audienceCount(tenantId, rules) });
}));

crmCampaignsRouter.post('/segments', valid(segment), (c) => guarded(c, 'POST /crm-campaigns/segments', async () => {
  const s = c.req.valid('json');
  const row = rowsOf(await sharedDb.execute(sql`
    INSERT INTO "crmSegments" ("tenantId", name, match, rules) VALUES (${who(c).tenantId}, ${s.name}, ${s.match}, ${JSON.stringify(s.rules)}::jsonb) RETURNING id, name, match, rules
  `))[0];
  return c.json(row, 201);
}));

crmCampaignsRouter.put('/segments/:id', valid(segment), (c) => guarded(c, 'PUT /crm-campaigns/segments/:id', async () => {
  const s = c.req.valid('json');
  const row = rowsOf(await sharedDb.execute(sql`
    UPDATE "crmSegments" SET name = ${s.name}, match = ${s.match}, rules = ${JSON.stringify(s.rules)}::jsonb, "updatedAt" = now()
    WHERE id = ${c.req.param('id')!} AND "tenantId" = ${who(c).tenantId} RETURNING id, name, match, rules
  `))[0];
  return row ? c.json(row) : c.json({ error: 'Segment not found' }, 404);
}));

crmCampaignsRouter.delete('/segments/:id', (c) => guarded(c, 'DELETE /crm-campaigns/segments/:id', async () => {
  const { tenantId } = who(c);
  const id = c.req.param('id')!;
  const used = rowsOf(await sharedDb.execute(sql`SELECT name FROM "crmCampaigns" WHERE "segmentId" = ${id} AND "tenantId" = ${tenantId} AND status = 'scheduled' LIMIT 1`))[0];
  if (used) return c.json({ error: `The scheduled campaign "${String(used['name'])}" uses this segment` }, 409);
  const gone = rowsOf(await sharedDb.execute(sql`DELETE FROM "crmSegments" WHERE id = ${id} AND "tenantId" = ${tenantId} RETURNING id`));
  return gone.length ? c.json({ success: true }) : c.json({ error: 'Segment not found' }, 404);
}));

// ── Opt-outs ──────────────────────────────────────────────────

const address = z.object({ email: z.string().trim().toLowerCase().email('Enter a complete email address').max(320) });

crmCampaignsRouter.get('/opt-outs', (c) => guarded(c, 'GET /crm-campaigns/opt-outs', async () => {
  const q = `%${(c.req.query('q') ?? '').trim().toLowerCase().replace(/[\\%_]/g, (x) => `\\${x}`)}%`;
  const { tenantId } = who(c);
  const rows = rowsOf(await sharedDb.execute(sql`SELECT email, source, detail, "createdAt", count(*) OVER ()::int AS total FROM "crmEmailOptOuts" WHERE "tenantId" = ${tenantId} AND email LIKE ${q} ORDER BY "createdAt" DESC LIMIT 100`));
  return c.json({ optOuts: rows.map(({ total: _t, ...r }) => r), total: Number(rows[0]?.['total'] ?? 0) });
}));
crmCampaignsRouter.post('/opt-outs', valid(address), (c) => guarded(c, 'POST /crm-campaigns/opt-outs', async () => {
  await optOut(who(c).tenantId, c.req.valid('json').email, 'manual');
  return c.json({ success: true }, 201);
}));
crmCampaignsRouter.post('/opt-outs/remove', valid(address), (c) => guarded(c, 'POST /crm-campaigns/opt-outs/remove', async () => {
  const gone = rowsOf(await sharedDb.execute(sql`DELETE FROM "crmEmailOptOuts" WHERE "tenantId" = ${who(c).tenantId} AND email = ${c.req.valid('json').email} RETURNING email`));
  return gone.length ? c.json({ success: true }) : c.json({ error: 'This address is not on the list' }, 404);
}));

// ── Campaigns ─────────────────────────────────────────────────

const campaign = z.object({
  name: z.string().trim().min(1, 'Give the campaign a name').max(120),
  subject: z.string().trim().max(200).default(''),
  subjectB: z.string().trim().max(200).nullish(),
  body: z.string().max(50_000).default(''),
  address: z.string().trim().max(300).default(''),
  audience: z.enum(['all', 'segment']).default('segment'),
  segmentId: z.string().nullish(),
  surveyId: z.string().nullish(),
});

const STATS = sql`
  count(r.id)::int AS recipients, (count(*) FILTER (WHERE r.status = 'sent'))::int AS sent, (count(*) FILTER (WHERE r.status = 'failed'))::int AS failed, (count(*) FILTER (WHERE r.status = 'skipped'))::int AS skipped,
  count(r."openedAt")::int AS opened, count(r."clickedAt")::int AS clicked, count(r."unsubscribedAt")::int AS unsubscribed, count(r."bouncedAt")::int AS bounced`;

const find = async (c: C): Promise<Row> => {
  const row = rowsOf(await sharedDb.execute(sql`SELECT * FROM "crmCampaigns" WHERE id = ${c.req.param('id')!} AND "tenantId" = ${who(c).tenantId}`))[0];
  if (!row) throw new CampaignError('Campaign not found', 404);
  return row;
};
const surveyOf = async (tenantId: string, id: unknown): Promise<SurveyBlock | null> => {
  const v = id ? rowsOf(await sharedDb.execute(sql`SELECT kind, question FROM "crmSurveys" WHERE id = ${String(id)} AND "tenantId" = ${tenantId}`))[0] : undefined;
  return v ? { kind: v['kind'] as SurveyBlock['kind'], question: String(v['question']) } : null;
};

/** A segment or survey of another company must not be usable, even with a known id. */
async function own(tenantId: string, b: z.infer<typeof campaign>) {
  const has = async (table: 'crmSegments' | 'crmSurveys', id?: string | null) => {
    if (!id) return null;
    if (!rowsOf(await sharedDb.execute(sql`SELECT 1 FROM ${sql.identifier(table)} WHERE id = ${id} AND "tenantId" = ${tenantId}`)).length) throw new CampaignError(table === 'crmSegments' ? 'Segment not found' : 'Survey not found', 404);
    return id;
  };
  return { segmentId: b.audience === 'segment' ? await has('crmSegments', b.segmentId) : null, surveyId: await has('crmSurveys', b.surveyId) };
}

crmCampaignsRouter.get('/', (c) => guarded(c, 'GET /crm-campaigns', async () => {
  const { tenantId } = who(c);
  const rows = rowsOf(await sharedDb.execute(sql`
    SELECT k.id, k.name, k.subject, k.status, k.error, k.audience, k."scheduledAt", k."startedAt", k."finishedAt", k."createdAt", g.name AS "segmentName", ${STATS}
    FROM "crmCampaigns" k LEFT JOIN "crmCampaignRecipients" r ON r."campaignId" = k.id LEFT JOIN "crmSegments" g ON g.id = k."segmentId"
    WHERE k."tenantId" = ${tenantId} GROUP BY k.id, g.name ORDER BY k."createdAt" DESC LIMIT 100
  `));
  const last = rowsOf(await sharedDb.execute(sql`SELECT address FROM "crmCampaigns" WHERE "tenantId" = ${tenantId} AND address <> '' ORDER BY "updatedAt" DESC LIMIT 1`))[0];
  return c.json({ campaigns: rows, emailReady: (await mailSettings(tenantId)).ready, publicAddress: publicAddressReady(), lastAddress: last?.['address'] ?? '' });
}));

crmCampaignsRouter.post('/draft', valid(z.object({ goal: z.string().trim().min(5, 'Say what the email is about').max(3000), audience: z.string().max(200).nullish(), tone: z.string().max(100).nullish() })), (c) => guarded(c, 'POST /crm-campaigns/draft', async () =>
  c.json(await draftCampaign(who(c).tenantId, c.req.valid('json')))));

crmCampaignsRouter.post('/', valid(campaign), (c) => guarded(c, 'POST /crm-campaigns', async () => {
  const { tenantId, identityId } = who(c);
  const b = c.req.valid('json');
  const o = await own(tenantId, b);
  const row = rowsOf(await sharedDb.execute(sql`
    INSERT INTO "crmCampaigns" ("tenantId", name, subject, "subjectB", body, address, audience, "segmentId", "surveyId", "createdBy")
    VALUES (${tenantId}, ${b.name}, ${b.subject}, ${b.subjectB || null}, ${b.body}, ${b.address}, ${b.audience}, ${o.segmentId}, ${o.surveyId}, ${identityId}) RETURNING id, status
  `))[0];
  return c.json(row, 201);
}));

crmCampaignsRouter.get('/:id', (c) => guarded(c, 'GET /crm-campaigns/:id', async () => {
  const { tenantId: _t, ...k } = await find(c);
  const variants = rowsOf(await sharedDb.execute(sql`SELECT r.variant, ${STATS} FROM "crmCampaignRecipients" r WHERE r."campaignId" = ${k['id'] as string} GROUP BY r.variant ORDER BY r.variant`));
  const people = rowsOf(await sharedDb.execute(sql`
    SELECT r.email, r.status, r.variant, r."contactId", r."sentAt", r."openedAt", r."clickedAt", r."unsubscribedAt", r."bouncedAt", ct.name FROM "crmCampaignRecipients" r JOIN "crmContacts" ct ON ct.id = r."contactId"
    WHERE r."campaignId" = ${k['id'] as string} ORDER BY r."clickedAt" DESC NULLS LAST, r."openedAt" DESC NULLS LAST, r."sentAt" DESC NULLS LAST LIMIT 200
  `));
  return c.json({ ...k, problem: problemWith(k), variants, people });
}));

crmCampaignsRouter.put('/:id', valid(campaign), (c) => guarded(c, 'PUT /crm-campaigns/:id', async () => {
  const { tenantId } = who(c);
  await find(c);
  const b = c.req.valid('json');
  const o = await own(tenantId, b);
  const row = rowsOf(await sharedDb.execute(sql`
    UPDATE "crmCampaigns" SET name = ${b.name}, subject = ${b.subject}, "subjectB" = ${b.subjectB || null}, body = ${b.body}, address = ${b.address}, audience = ${b.audience}, "segmentId" = ${o.segmentId}, "surveyId" = ${o.surveyId}, "updatedAt" = now()
    WHERE id = ${c.req.param('id')!} AND "tenantId" = ${tenantId} AND status = 'draft' RETURNING id, status
  `))[0];
  return row ? c.json(row) : c.json({ error: 'Only a draft can be changed' }, 409);
}));

crmCampaignsRouter.delete('/:id', (c) => guarded(c, 'DELETE /crm-campaigns/:id', async () => {
  await find(c);
  const gone = rowsOf(await sharedDb.execute(sql`DELETE FROM "crmCampaigns" WHERE id = ${c.req.param('id')!} AND "tenantId" = ${who(c).tenantId} AND status <> 'sending' RETURNING id`));
  return gone.length ? c.json({ success: true }) : c.json({ error: 'Stop the campaign first' }, 409);
}));

/** Who would get it and how it looks for one of them. */
crmCampaignsRouter.get('/:id/preview', (c) => guarded(c, 'GET /crm-campaigns/:id/preview', async () => {
  const { tenantId } = who(c);
  const k = await find(c);
  let rules: RuleSet | null = null;
  if (k['audience'] === 'segment') {
    const s = k['segmentId'] ? rowsOf(await sharedDb.execute(sql`SELECT match, rules FROM "crmSegments" WHERE id = ${k['segmentId'] as string} AND "tenantId" = ${tenantId}`))[0] : undefined;
    rules = s ? rulesOf(s) : null;
    if (!rules) return c.json({ counts: null, mail: await mailFor(tenantId, k, {}) });
  }
  const one = rowsOf(await sharedDb.execute(sql`SELECT c.name, c.email, c.phone, c.title, COALESCE(co.name, c.company) AS company ${contactsFrom(tenantId, rules)} AND ${validEmail} ORDER BY c."updatedAt" DESC LIMIT 1`))[0];
  return c.json({ counts: await audienceCount(tenantId, rules), mail: await mailFor(tenantId, k, one ?? {}) });
}));

const mailFor = async (tenantId: string, k: Row, contact: Row) => buildMail({
  subject: String(k['subject']), body: String(k['body']), contact, address: String(k['address']), company: (await companyName(tenantId)) ?? '',
  senderName: (await mailSettings(tenantId)).senderName, survey: await surveyOf(tenantId, k['surveyId']),
});

/** Goes to the person who asks for it only, so it cannot be used to write to customers around the opt-out list. */
crmCampaignsRouter.post('/:id/test', (c) => guarded(c, 'POST /crm-campaigns/:id/test', async () => {
  const { tenantId, identityId } = who(c);
  const k = await find(c);
  const me = rowsOf(await sharedDb.execute(sql`SELECT name, email FROM users WHERE "identityId"::text = ${identityId} AND "tenantId"::text = ${tenantId}`))[0];
  if (!me?.['email']) throw new CampaignError('Your account has no email address');
  if (!(await mailSettings(tenantId)).ready) throw new CampaignError('Set up outgoing email under Settings first');
  const mail = await mailFor(tenantId, k, me);
  if ((await sendEmail(tenantId, String(me['email']), `[Test] ${mail.subject}`, mail.html, 'crm.campaign_test', { text: mail.text })) !== 'sent') throw new CampaignError('The test could not be sent. Check the email settings.', 502);
  return c.json({ sentTo: me['email'] });
}));

crmCampaignsRouter.post('/:id/send', valid(z.object({ at: z.string().datetime({ offset: true, message: 'Choose a date and time' }).nullish() })), (c) => guarded(c, 'POST /crm-campaigns/:id/send', async () => {
  const { tenantId } = who(c);
  const { at } = c.req.valid('json');
  const k = await find(c);
  if (!at) return c.json({ status: 'sending', recipients: await launch(tenantId, String(k['id']), 'draft') });
  if (new Date(at).getTime() < Date.now() + 60_000) throw new CampaignError('Choose a time in the future', 400);
  const problem = problemWith(k) ?? (k['audience'] === 'segment' && !k['segmentId'] ? 'Choose who gets this campaign' : null);
  if (problem) throw new CampaignError(problem);
  if (!(await mailSettings(tenantId)).ready) throw new CampaignError('Set up outgoing email under Settings first');
  const row = rowsOf(await sharedDb.execute(sql`UPDATE "crmCampaigns" SET status = 'scheduled', "scheduledAt" = ${at}::timestamptz, "updatedAt" = now() WHERE id = ${k['id'] as string} AND status = 'draft' RETURNING "scheduledAt"`))[0];
  if (!row) throw new CampaignError('This campaign was already started');
  return c.json({ status: 'scheduled', scheduledAt: row['scheduledAt'] });
}));

crmCampaignsRouter.post('/:id/stop', (c) => guarded(c, 'POST /crm-campaigns/:id/stop', async () => {
  const k = await find(c);
  const id = String(k['id']);
  // Nothing was sent yet, so it simply becomes a draft again.
  if (rowsOf(await sharedDb.execute(sql`UPDATE "crmCampaigns" SET status = 'draft', "scheduledAt" = NULL WHERE id = ${id} AND status = 'scheduled' RETURNING id`)).length) return c.json({ status: 'draft' });
  if (!rowsOf(await sharedDb.execute(sql`UPDATE "crmCampaigns" SET status = 'stopped', "finishedAt" = now() WHERE id = ${id} AND status = 'sending' RETURNING id`)).length) throw new CampaignError('This campaign is not running');
  await sharedDb.execute(sql`UPDATE "crmCampaignRecipients" SET status = 'skipped' WHERE "campaignId" = ${id} AND status = 'pending'`);
  return c.json({ status: 'stopped' });
}));

crmCampaignsRouter.post('/:id/copy', (c) => guarded(c, 'POST /crm-campaigns/:id/copy', async () => {
  const k = await find(c);
  const row = rowsOf(await sharedDb.execute(sql`
    INSERT INTO "crmCampaigns" ("tenantId", name, subject, "subjectB", body, address, audience, "segmentId", "surveyId", "createdBy")
    SELECT "tenantId", left(name, 110) || ' (copy)', subject, "subjectB", body, address, audience, "segmentId", "surveyId", ${who(c).identityId} FROM "crmCampaigns" WHERE id = ${k['id'] as string} RETURNING id
  `))[0];
  return c.json(row, 201);
}));
