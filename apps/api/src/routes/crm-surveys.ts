/** Surveys (/api/v1/crm-surveys) and the pages behind the links in emails (/m). */
import { Hono, type Context } from 'hono';
import { zValidator } from '@hono/zod-validator';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { sharedDb } from '../shared.js';
import type { TenantContext } from '../middleware/tenant-context.js';
import { handleRouteError } from '../lib/api-error.js';
import { linkIsValid, scaleText, scores } from '../lib/campaign-mail.js';
import { rowsOf, type Row } from '../lib/campaigns.js';
import { optOut } from '../lib/opt-outs.js';
import { companyName } from '../lib/company.js';
import { AiUnavailableError } from '../lib/crm-ai.js';
import { esc } from '../lib/html.js';
import { saveAnswer, summarizeComments, surveyMonths, surveyStats, type Kind } from '../lib/surveys.js';

type Vars = { Variables: TenantContext };
type C = Context<Vars>;
export const crmSurveysRouter = new Hono<Vars>();
const tenantOf = (c: C) => (c.get('tenantCtx') as { tenantId: string }).tenantId;

async function guarded(c: C, label: string, fn: () => Promise<Response>): Promise<Response> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof AiUnavailableError) return c.json({ error: err.message }, 503);
    return handleRouteError(c, err, label);
  }
}

const survey = z.object({
  name: z.string().trim().min(1, 'Give the survey a name').max(100),
  kind: z.enum(['nps', 'csat']),
  question: z.string().trim().min(3, 'Write a question').max(300),
  followUp: z.string().trim().min(1).max(300),
  thanks: z.string().trim().min(1).max(500),
  afterTicket: z.boolean(),
  waitDays: z.number().int().min(0).max(730),
  active: z.boolean(),
});
const valid = zValidator('json', survey, (r, c) => {
  if (!r.success) return c.json({ error: r.error.issues[0]?.message ?? 'Check what you entered' }, 400);
  return undefined;
});
const find = async (c: C): Promise<Row | null> => rowsOf(await sharedDb.execute(sql`SELECT * FROM "crmSurveys" WHERE id = ${c.req.param('id')!} AND "tenantId" = ${tenantOf(c)}`))[0] ?? null;

crmSurveysRouter.get('/', (c) => guarded(c, 'GET /crm-surveys', async () => c.json({ surveys: await surveyStats(tenantOf(c)) })));

crmSurveysRouter.post('/', valid, (c) => guarded(c, 'POST /crm-surveys', async () => {
  const s = c.req.valid('json');
  const row = rowsOf(await sharedDb.execute(sql`
    INSERT INTO "crmSurveys" ("tenantId", name, kind, question, "followUp", thanks, "afterTicket", "afterTicketSince", "waitDays", active)
    VALUES (${tenantOf(c)}, ${s.name}, ${s.kind}, ${s.question}, ${s.followUp}, ${s.thanks}, ${s.afterTicket}, CASE WHEN ${s.afterTicket}::boolean THEN now() END, ${s.waitDays}, ${s.active}) RETURNING id
  `))[0];
  return c.json(row, 201);
}));

crmSurveysRouter.put('/:id', valid, (c) => guarded(c, 'PUT /crm-surveys/:id', async () => {
  const s = c.req.valid('json');
  const old = await find(c);
  if (!old) return c.json({ error: 'Survey not found' }, 404);
  const answered = rowsOf(await sharedDb.execute(sql`SELECT 1 FROM "crmSurveyAnswers" WHERE "surveyId" = ${old['id'] as string} LIMIT 1`)).length;
  if (answered && s.kind !== old['kind']) return c.json({ error: 'The scale cannot change after a survey was sent. Create a new survey.' }, 409);
  await sharedDb.execute(sql`
    UPDATE "crmSurveys" SET name = ${s.name}, kind = ${s.kind}, question = ${s.question}, "followUp" = ${s.followUp}, thanks = ${s.thanks}, "waitDays" = ${s.waitDays}, active = ${s.active},
      "afterTicketSince" = CASE WHEN ${s.afterTicket}::boolean AND ${s.active}::boolean THEN CASE WHEN "afterTicket" AND active THEN "afterTicketSince" ELSE now() END END, "afterTicket" = ${s.afterTicket}
    WHERE id = ${old['id'] as string}
  `);
  return c.json({ success: true });
}));

crmSurveysRouter.delete('/:id', (c) => guarded(c, 'DELETE /crm-surveys/:id', async () => {
  const s = await find(c);
  if (!s) return c.json({ error: 'Survey not found' }, 404);
  const used = rowsOf(await sharedDb.execute(sql`SELECT name FROM "crmCampaigns" WHERE "surveyId" = ${s['id'] as string} AND status IN ('scheduled', 'sending') LIMIT 1`))[0];
  if (used) return c.json({ error: `The campaign "${String(used['name'])}" is using this survey` }, 409);
  await sharedDb.execute(sql`DELETE FROM "crmSurveys" WHERE id = ${s['id'] as string}`);
  return c.json({ success: true });
}));

crmSurveysRouter.get('/:id/answers', (c) => guarded(c, 'GET /crm-surveys/:id/answers', async () => {
  const s = await find(c);
  if (!s) return c.json({ error: 'Survey not found' }, 404);
  const answers = rowsOf(await sharedDb.execute(sql`
    SELECT a.id, a.score, a.comment, a.email, a."contactId", a."ticketId", a."answeredAt", ct.name FROM "crmSurveyAnswers" a LEFT JOIN "crmContacts" ct ON ct.id = a."contactId"
    WHERE a."surveyId" = ${s['id'] as string} AND a.score IS NOT NULL ORDER BY a."answeredAt" DESC LIMIT 100
  `));
  return c.json({ answers, months: await surveyMonths(String(s['id']), s['kind'] as Kind) });
}));

crmSurveysRouter.post('/:id/summary', (c) => guarded(c, 'POST /crm-surveys/:id/summary', async () => {
  const s = await find(c);
  if (!s) return c.json({ error: 'Survey not found' }, 404);
  const r = await summarizeComments(tenantOf(c), String(s['id']), s['kind'] as Kind);
  return r ? c.json(r) : c.json({ error: 'There are not enough comments to summarise yet. Three are needed.' }, 409);
}));

// ── Pages for customers ───────────────────────────────────────
// Mail scanners open every link in an email, so opening a page never changes anything. Only the button does.

export const publicMailRouter = new Hono();

const page = (title: string, body: string) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${esc(title)}</title>
<style>body{font:16px/1.5 system-ui,sans-serif;color:#111827;background:#f3f4f6;margin:0;padding:24px}main{max-width:520px;margin:6vh auto;background:#fff;border-radius:12px;padding:28px}h1{font-size:20px;margin:0 0 12px}button{font:inherit;border:0;border-radius:8px;padding:11px 20px;background:#4f46e5;color:#fff;cursor:pointer}
fieldset{border:0;padding:0;margin:16px 0}.s{display:flex;flex-wrap:wrap;gap:6px}.s label{position:relative}.s input{position:absolute;opacity:0}.s span{display:block;min-width:24px;padding:9px 8px;text-align:center;border:1px solid #c7d2fe;border-radius:8px;cursor:pointer}.s input:checked+span{background:#4f46e5;border-color:#4f46e5;color:#fff}.s input:focus-visible+span{outline:2px solid #111827;outline-offset:2px}
textarea{font:inherit;width:100%;box-sizing:border-box;padding:10px;border:1px solid #d1d5db;border-radius:8px;margin:6px 0 16px}small,.q{color:#6b7280}</style></head><body><main>${body}</main></body></html>`;
const invalid = page('Link not valid', '<h1>This link is not valid</h1><p>Please use the complete link from the email.</p>');

const recipient = async (c: Context): Promise<Row | null> => {
  const id = c.req.param('id') ?? '';
  if (!linkIsValid(id, 'unsubscribe', c.req.param('sig') ?? '')) return null;
  return rowsOf(await sharedDb.execute(sql`SELECT id, "tenantId", email FROM "crmCampaignRecipients" WHERE id = ${id}`))[0] ?? null;
};

publicMailRouter.get('/u/:id/:sig', async (c) => {
  const r = await recipient(c);
  if (!r) return c.html(invalid, 404);
  const company = (await companyName(String(r['tenantId']))) ?? 'this sender';
  return c.html(page('Unsubscribe', `<h1>Unsubscribe</h1><p>Stop marketing emails from ${esc(company)} to ${esc(r['email'])}?</p><form method="post"><button>Unsubscribe</button></form>`));
});

// Mail programs call this directly for their own unsubscribe button (RFC 8058).
publicMailRouter.post('/u/:id/:sig', async (c) => {
  const r = await recipient(c);
  if (!r) return c.html(invalid, 404);
  await optOut(String(r['tenantId']), String(r['email']), 'link');
  await sharedDb.execute(sql`UPDATE "crmCampaignRecipients" SET "unsubscribedAt" = COALESCE("unsubscribedAt", now()) WHERE id = ${r['id'] as string}`);
  return c.html(page('Unsubscribed', '<h1>You are unsubscribed</h1><p>You will not get marketing emails from this sender any more.</p>'));
});

const invitation = async (c: Context): Promise<Row | null> => {
  const id = c.req.param('id') ?? '';
  if (!linkIsValid(id, 'survey', c.req.param('sig') ?? '')) return null;
  return rowsOf(await sharedDb.execute(sql`
    SELECT s.id, s.score, s.comment, s."tenantId", v.kind, v.question, v."followUp", v.thanks FROM "crmSurveyAnswers" s JOIN "crmSurveys" v ON v.id = s."surveyId" WHERE s.id = ${id}
  `))[0] ?? null;
};

publicMailRouter.get('/s/:id/:sig', async (c) => {
  const s = await invitation(c);
  if (!s) return c.html(invalid, 404);
  const kind = s['kind'] as Kind;
  const chosen = c.req.query('score') ?? (s['score'] === null ? '' : String(s['score']));
  const company = (await companyName(String(s['tenantId']))) ?? '';
  return c.html(page(String(s['question']), `<p class="q">${esc(company)}</p><form method="post"><fieldset><legend><h1>${esc(s['question'])}</h1></legend><div class="s">${scores(kind).map((n) => `<label><input type="radio" name="score" value="${n}" required${String(n) === chosen ? ' checked' : ''}><span>${n}</span></label>`).join('')}</div><small>${scaleText(kind)}</small></fieldset>
<label>${esc(s['followUp'])}<textarea name="comment" rows="4" maxlength="4000">${esc(s['comment'] ?? '')}</textarea></label><button>Send</button></form>`));
});

publicMailRouter.post('/s/:id/:sig', async (c) => {
  const s = await invitation(c);
  if (!s) return c.html(invalid, 404);
  const f = await c.req.parseBody();
  const score = typeof f['score'] === 'string' && /^\d{1,2}$/.test(f['score']) ? Number(f['score']) : -1;
  if (!scores(s['kind'] as Kind).includes(score)) return c.html(page('Choose a score', '<h1>Please choose a score</h1><p>Go back and choose one of the numbers.</p>'), 400);
  await saveAnswer(String(s['id']), score, String(f['comment'] ?? '').trim().slice(0, 4000));
  return c.html(page('Thank you', `<h1>${esc(s['thanks'])}</h1>`));
});
