/** Email campaigns: who gets one, sending in small batches, and the opt-out list. */
import { sql } from 'drizzle-orm';
import type { LLMProvider } from '@veska/core';
import { sharedDb } from '../shared.js';
import { sendEmail } from '../workers/email-worker.js';
import { buildMail, surveyLink, unsubscribeLink, type SurveyBlock } from './campaign-mail.js';
import { companyName } from './company.js';
import { complete, parseJson } from './crm-ai.js';
import { notifyEvent } from './notify.js';
import { contactsFrom, refusesEmail, ruleSet, validEmail, type RuleSet } from './segments.js';
import { TEMPLATE_VARS, publicBase, unknownPlaceholders } from './sequences.js';

export type Row = Record<string, unknown>;
export const rowsOf = (r: unknown): Row[] => (r as { rows?: Row[] }).rows ?? (r as Row[]) ?? [];
export class CampaignError extends Error {
  constructor(message: string, readonly status: 400 | 404 | 409 | 502 = 409) {
    super(message);
  }
}

const perMinute = () => Math.min(Math.max(Number(process.env['CAMPAIGN_EMAILS_PER_MINUTE']) || 60, 1), 5000);
const BATCH = 10;

export const mailSettings = async (tenantId: string): Promise<{ ready: boolean; senderName: string }> => {
  const s = rowsOf(await sharedDb.execute(sql`SELECT "smtpHost", "smtpFromEmail", "smtpFromName" FROM "tenantSettings" WHERE "tenantId" = ${tenantId}`))[0];
  return { ready: Boolean(s?.['smtpHost'] && s['smtpFromEmail']), senderName: String(s?.['smtpFromName'] ?? '') };
};

/** What still has to be done before a campaign can be sent, or null. */
export function problemWith(c: Row): string | null {
  const text = [c['subject'], c['subjectB'], c['body']].map((x) => String(x ?? '')).join('\n');
  if (!String(c['subject'] ?? '').trim() || !String(c['body'] ?? '').trim()) return 'Write a subject and a text first';
  const bad = unknownPlaceholders(text, TEMPLATE_VARS);
  if (bad.length) return `Unknown placeholder ${bad.join(', ')}. Use ${TEMPLATE_VARS.join(', ')}`;
  if (/\[ADD[:\]]/i.test(text)) return 'Fill in the parts marked [ADD: ...] first';
  if (String(c['address'] ?? '').trim().length < 8) return 'Add your postal address. The law in many countries requires it in marketing emails.';
  return null;
}

async function rulesOf(tenantId: string, c: Row): Promise<RuleSet | null> {
  if (c['audience'] === 'all') return null;
  const s = c['segmentId'] ? rowsOf(await sharedDb.execute(sql`SELECT match, rules FROM "crmSegments" WHERE id = ${c['segmentId'] as string} AND "tenantId" = ${tenantId}`))[0] : undefined;
  const parsed = ruleSet.safeParse(s);
  if (!parsed.success) throw new CampaignError('Choose who gets this campaign');
  return parsed.data;
}

/** Checks a campaign, fixes its list of recipients and starts it. The job sends the emails. */
export async function launch(tenantId: string, id: string, from: 'draft' | 'scheduled'): Promise<number> {
  const c = rowsOf(await sharedDb.execute(sql`SELECT * FROM "crmCampaigns" WHERE id = ${id} AND "tenantId" = ${tenantId}`))[0];
  if (!c) throw new CampaignError('Campaign not found', 404);
  const problem = problemWith(c);
  if (problem) throw new CampaignError(problem);
  if (!(await mailSettings(tenantId)).ready) throw new CampaignError('Set up outgoing email under Settings first');
  const rules = await rulesOf(tenantId, c);
  return sharedDb.transaction(async (tx) => {
    const mine = rowsOf(await tx.execute(sql`
      UPDATE "crmCampaigns" SET status = 'sending', error = NULL, "startedAt" = now(), "updatedAt" = now() WHERE id = ${id} AND "tenantId" = ${tenantId} AND status = ${from} RETURNING id
    `));
    if (!mine.length) throw new CampaignError('This campaign was already started');
    const added = rowsOf(await tx.execute(sql`
      INSERT INTO "crmCampaignRecipients" ("tenantId", "campaignId", "contactId", email, variant)
      SELECT ${tenantId}, ${id}, x.id, x.email, CASE WHEN ${Boolean(c['subjectB'])}::boolean AND row_number() OVER (ORDER BY md5(x.id)) % 2 = 0 THEN 'b' ELSE 'a' END
      FROM (
        SELECT DISTINCT ON (lower(c.email)) c.id, lower(c.email) AS email ${contactsFrom(tenantId, rules)} AND ${validEmail} AND NOT ${refusesEmail}
          AND NOT EXISTS (SELECT 1 FROM "crmSurveys" v JOIN "crmSurveyAnswers" s ON s."surveyId" = v.id
            WHERE v.id = ${(c['surveyId'] as string) ?? null} AND s.email = lower(c.email) AND s."sentAt" > now() - v."waitDays" * interval '1 day')
        ORDER BY lower(c.email), c."updatedAt" DESC
      ) x RETURNING id
    `)).length;
    if (!added) throw new CampaignError('Nobody can get this campaign. The contacts have no email address, opted out, or were asked recently.');
    return added;
  });
}

async function stopWith(c: Row, error: string): Promise<void> {
  await sharedDb.execute(sql`UPDATE "crmCampaigns" SET status = 'stopped', error = ${error}, "finishedAt" = now() WHERE id = ${c['id'] as string}`);
  await sharedDb.execute(sql`UPDATE "crmCampaignRecipients" SET status = 'skipped' WHERE "campaignId" = ${c['id'] as string} AND status = 'pending'`);
  await notifyEvent(String(c['tenantId']), 'crm.campaign_stopped', { title: `Campaign stopped: ${String(c['name'])}`, text: error, link: '/dashboard/crm/campaigns' })
    .catch((err: unknown) => console.error('[campaigns] notification failed:', err));
}

export type Send = typeof sendEmail;

async function sendOne(c: Row, r: Row, survey: Row | null, info: { company: string; senderName: string }, send: Send): Promise<void> {
  const tenantId = String(c['tenantId']);
  const id = String(r['id']);
  // Somebody can opt out while a long campaign is on its way.
  const contact = rowsOf(await sharedDb.execute(sql`
    SELECT c.id, c.name, c.email, c.phone, c.title, c."ownerId", COALESCE(co.name, c.company) AS company, ${refusesEmail} AS refuses
    FROM "crmContacts" c LEFT JOIN "crmCompanies" co ON co.id = c."companyId" WHERE c.id = ${r['contactId'] as string}
  `))[0];
  const done = (status: string) => sharedDb.execute(sql`UPDATE "crmCampaignRecipients" SET status = ${status}, "sentAt" = CASE WHEN ${status} = 'sent' THEN now() END WHERE id = ${id}`);
  if (!contact || contact['refuses'] || String(contact['email'] ?? '').toLowerCase() !== r['email']) return void (await done('skipped'));

  let block: SurveyBlock | null = null;
  let answerId: string | null = null;
  if (survey) {
    answerId = String(rowsOf(await sharedDb.execute(sql`
      INSERT INTO "crmSurveyAnswers" ("tenantId", "surveyId", "contactId", "campaignId", email) VALUES (${tenantId}, ${survey['id'] as string}, ${contact['id'] as string}, ${c['id'] as string}, ${r['email'] as string}) RETURNING id
    `))[0]!['id']);
    block = { kind: survey['kind'] as SurveyBlock['kind'], question: String(survey['question']), link: surveyLink(answerId) };
  }
  const mail = buildMail({
    subject: String(r['variant'] === 'b' && c['subjectB'] ? c['subjectB'] : c['subject']), body: String(c['body']), contact, address: String(c['address']), recipientId: id, survey: block, ...info,
  });
  const result = await send(tenantId, String(r['email']), mail.subject, mail.html, 'crm.campaign', {
    text: mail.text,
    headers: { 'List-Unsubscribe': `<${unsubscribeLink(id)}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click', Precedence: 'bulk' },
  });
  await done(result === 'sent' ? 'sent' : 'failed');
  if (result !== 'sent') {
    if (answerId) await sharedDb.execute(sql`DELETE FROM "crmSurveyAnswers" WHERE id = ${answerId}`);
    return;
  }
  await sharedDb.execute(sql`
    INSERT INTO "crmActivities" ("tenantId", type, subject, body, "contactId", "ownerId", "completedAt", metadata)
    VALUES (${tenantId}, 'email', ${mail.subject}, ${mail.text.slice(0, 2000)}, ${contact['id'] as string}, ${(contact['ownerId'] as string) ?? null}, now(),
      ${JSON.stringify({ direction: 'outbound', campaignId: c['id'], campaignName: c['name'], trackingId: id, delivery: 'sent', opens: 0, clicks: 0 })}::jsonb)
  `);
}

/** One round, run every minute: starts what is due and sends up to the limit for each campaign. */
export async function runCampaigns(opts: { tenantId?: string; send?: Send; limit?: number } = {}): Promise<{ sent: number }> {
  const only = opts.tenantId ?? null;
  for (const c of rowsOf(await sharedDb.execute(sql`SELECT * FROM "crmCampaigns" WHERE status = 'scheduled' AND "scheduledAt" <= now() AND (${only}::text IS NULL OR "tenantId" = ${only})`))) {
    try {
      await launch(String(c['tenantId']), String(c['id']), 'scheduled');
    } catch (err) {
      if (err instanceof CampaignError) await stopWith(c, err.message);
      else console.error('[campaigns] could not start:', err);
    }
  }
  // If the server stopped in the middle of sending, nobody knows whether the email went out. Not sending twice matters more.
  await sharedDb.execute(sql`UPDATE "crmCampaignRecipients" SET status = 'failed' WHERE status = 'sending' AND "claimedAt" < now() - interval '15 minutes'`);

  let total = 0;
  const running = rowsOf(await sharedDb.execute(sql`SELECT * FROM "crmCampaigns" WHERE status = 'sending' AND (${only}::text IS NULL OR "tenantId" = ${only}) ORDER BY "startedAt"`));
  await Promise.all(running.map(async (c) => {
    try {
      total += await sendRound(c, opts.send ?? sendEmail, opts.limit ?? perMinute());
    } catch (err) {
      console.error(`[campaigns] ${String(c['id'])} failed:`, err instanceof Error ? err.message : err);
    }
  }));
  return { sent: total };
}

async function sendRound(c: Row, send: Send, limit: number): Promise<number> {
  const tenantId = String(c['tenantId']);
  const id = String(c['id']);
  const survey = c['surveyId'] ? (rowsOf(await sharedDb.execute(sql`SELECT * FROM "crmSurveys" WHERE id = ${c['surveyId'] as string}`))[0] ?? null) : null;
  const info = { company: (await companyName(tenantId)) ?? '', senderName: (await mailSettings(tenantId)).senderName };
  let tried = 0;
  while (tried < limit) {
    // The status is part of the claim, so stopping a campaign takes effect within one small batch.
    const batch = rowsOf(await sharedDb.execute(sql`
      UPDATE "crmCampaignRecipients" SET status = 'sending', "claimedAt" = now() WHERE id IN (
        SELECT r.id FROM "crmCampaignRecipients" r JOIN "crmCampaigns" k ON k.id = r."campaignId" AND k.status = 'sending'
        WHERE r."campaignId" = ${id} AND r.status = 'pending' ORDER BY r.id LIMIT ${Math.min(BATCH, limit - tried)} FOR UPDATE OF r SKIP LOCKED
      ) RETURNING *
    `));
    if (!batch.length) break;
    tried += batch.length;
    await Promise.all(batch.map((r) => sendOne(c, r, survey, info, send).catch(async (err: unknown) => {
      console.error('[campaigns] email failed:', err instanceof Error ? err.message : err);
      await sharedDb.execute(sql`UPDATE "crmCampaignRecipients" SET status = 'failed' WHERE id = ${r['id'] as string} AND status = 'sending'`);
    })));
    const s = rowsOf(await sharedDb.execute(sql`
      SELECT count(*) FILTER (WHERE status = 'sent') AS sent, count(*) FILTER (WHERE status = 'failed') AS failed FROM "crmCampaignRecipients" WHERE "campaignId" = ${id}
    `))[0]!;
    if (Number(s['failed']) >= 10 && Number(s['failed']) > Number(s['sent'])) {
      await stopWith(c, 'Most emails could not be sent, so sending was stopped. Check the email settings and the email log.');
      return tried;
    }
  }
  await sharedDb.execute(sql`
    UPDATE "crmCampaigns" SET status = 'sent', "finishedAt" = now() WHERE id = ${id} AND status = 'sending'
      AND NOT EXISTS (SELECT 1 FROM "crmCampaignRecipients" WHERE "campaignId" = ${id} AND status IN ('pending', 'sending'))
  `);
  return tried;
}

/** Stops marketing email to an address, including sequences that are running. */
export async function optOut(tenantId: string, address: string, source: string): Promise<void> {
  const email = address.trim().toLowerCase();
  const added = rowsOf(await sharedDb.execute(sql`
    INSERT INTO "crmEmailOptOuts" ("tenantId", email, source) VALUES (${tenantId}, ${email}, ${source}) ON CONFLICT DO NOTHING RETURNING email
  `));
  if (!added.length) return;
  await sharedDb.execute(sql`
    UPDATE "crmSequenceEnrollments" SET status = 'stopped', "stoppedReason" = 'do_not_contact', "nextRunAt" = NULL, "finishedAt" = now(), "updatedAt" = now()
    WHERE "tenantId" = ${tenantId} AND status IN ('active', 'paused') AND "contactId" IN (SELECT id FROM "crmContacts" WHERE "tenantId" = ${tenantId} AND lower(email) = ${email})
  `);
  await sharedDb.execute(sql`
    INSERT INTO "crmActivities" ("tenantId", type, subject, "contactId", "completedAt", metadata)
    SELECT ${tenantId}, 'note', 'Opted out of marketing emails', id, now(), ${JSON.stringify({ unsubscribe: true, source })}::jsonb FROM "crmContacts" WHERE "tenantId" = ${tenantId} AND lower(email) = ${email}
  `);
}

export async function draftCampaign(tenantId: string, input: { goal: string; audience?: string | null; tone?: string | null }, llm?: LLMProvider) {
  const system = [
    `You write marketing emails for ${(await companyName(tenantId)) ?? 'a company'}. Write in the language of the request.`,
    'Under 160 words, clear and honest, one call to action. No em dashes, no exaggeration, no pressure.',
    'Use only facts from the request. Never invent prices, dates, discounts, links, results or customer quotes. Where something is missing, write [ADD: what is missing].',
    'Format: blank lines between paragraphs, "# " for a heading, "- " for a list, **bold**, and [Button text](https://...) alone on a line for a button.',
    `You may use {{first_name | there}} and {{company | your company}}. No other placeholders. Do not write a footer or an unsubscribe line.`,
    'Reply with JSON only: {"subject": "...", "subjectB": "a different subject to test", "body": "..."}.',
  ].join('\n');
  const raw = await complete(tenantId, 'crm.campaign_draft', system, `Request: ${input.goal}\nAudience: ${input.audience ?? 'customers and leads'}\nTone: ${input.tone ?? 'friendly and professional'}`, 1200, llm);
  const p = parseJson<{ subject?: unknown; subjectB?: unknown; body?: unknown }>(raw);
  if (typeof p?.subject !== 'string' || typeof p.body !== 'string' || !p.body.trim()) throw new CampaignError('The AI gave no usable text. Try again.', 502);
  return { subject: p.subject.trim().slice(0, 200), subjectB: typeof p.subjectB === 'string' ? p.subjectB.trim().slice(0, 200) : '', body: p.body.trim().slice(0, 20_000) };
}

export const publicAddressReady = () => /^https:\/\//.test(publicBase());
