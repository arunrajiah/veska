// Sequence runner: executes due enrollment steps and stops sequences when a
// contact replies, books a meeting or opts out. Called by the repeatable
// "crm.run_sequences" job (every 5 minutes) and the manual run endpoint.

import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { sharedDb } from '../shared.js';
import { connectionFor, deliver } from './channels.js';
import { sendEmail, type EmailDelivery } from '../workers/email-worker.js';
import { renderTemplate, contactVars, scheduleNext, normalizeWindow, emailHtml, phoneKey } from './sequences.js';

type Row = Record<string, unknown>;
const rowsOf = (r: unknown): Row[] => ((r as { rows?: Row[] }).rows ?? (r as Row[])) ?? [];

export type Delivery = EmailDelivery | 'no_channel';

export interface Senders {
  email(tenantId: string, to: string, subject: string, html: string): Promise<Delivery>;
  whatsapp(tenantId: string, to: string, text: string): Promise<Delivery>;
}

async function sendWhatsApp(tenantId: string, to: string, text: string): Promise<Delivery> {
  const conn = await connectionFor(tenantId, 'whatsapp');
  if (!conn) return 'no_channel';
  try {
    await deliver(conn, to, text);
    return 'sent';
  } catch (err) {
    console.error('[sequences] WhatsApp send failed:', err instanceof Error ? err.message : err);
    return 'failed';
  }
}

export const defaultSenders: Senders = {
  email: (tenantId, to, subject, html) => sendEmail(tenantId, to, subject, html, 'crm.sequence_step'),
  whatsapp: sendWhatsApp,
};

export interface RunResult {
  processed: number;
  sent: number;
  tasks: number;
  completed: number;
  stopped: number;
  failed: number;
}

/**
 * Claim and run due enrollments. Claiming pushes nextRunAt out by a 10 minute
 * lease with FOR UPDATE SKIP LOCKED, so overlapping runners never double-send;
 * a crash mid-step simply retries after the lease.
 */
export async function runDueEnrollments(opts: {
  tenantId?: string;
  now?: Date;
  limit?: number;
  senders?: Senders;
} = {}): Promise<RunResult> {
  const now = opts.now ?? new Date();
  const senders = opts.senders ?? defaultSenders;
  const limit = Math.min(opts.limit ?? 200, 1000);
  const tenantId = opts.tenantId ?? null;
  const result: RunResult = { processed: 0, sent: 0, tasks: 0, completed: 0, stopped: 0, failed: 0 };

  const claimed = rowsOf(await sharedDb.execute(sql`
    UPDATE "crmSequenceEnrollments" e SET "nextRunAt" = ${now.toISOString()}::timestamptz + interval '10 minutes'
    WHERE e.id IN (
      SELECT x.id FROM "crmSequenceEnrollments" x
      JOIN "crmSequences" s ON s.id = x."sequenceId" AND s.active
      WHERE x.status = 'active' AND x."nextRunAt" <= ${now.toISOString()}::timestamptz
        AND (${tenantId}::text IS NULL OR x."tenantId" = ${tenantId})
      ORDER BY x."nextRunAt"
      LIMIT ${limit}
      FOR UPDATE OF x SKIP LOCKED
    )
    RETURNING e.*
  `));

  for (const e of claimed) {
    result.processed++;
    try {
      const outcome = await runOne(e, now, senders);
      result[outcome]++;
    } catch (err) {
      result.failed++;
      console.error(`[sequences] enrollment ${String(e['id'])} failed:`, err instanceof Error ? err.message : err);
    }
  }
  return result;
}

async function finish(e: Row, status: 'completed' | 'stopped', reason: string | null) {
  await sharedDb.execute(sql`
    UPDATE "crmSequenceEnrollments"
    SET status = ${status}, "stoppedReason" = ${reason}, "nextRunAt" = NULL, "finishedAt" = now(), "updatedAt" = now()
    WHERE id = ${e['id'] as string}
  `);
}

async function runOne(e: Row, now: Date, senders: Senders): Promise<'sent' | 'tasks' | 'completed' | 'stopped' | 'failed'> {
  const tenantId = String(e['tenantId']);
  const [ctx] = rowsOf(await sharedDb.execute(sql`
    SELECT s."stopOnReply", s."stopOnMeeting", s."sendWindow", s.name AS "sequenceName",
      ct.id AS "contactId", ct.name, ct.email, ct.phone, ct.title,
      (ct."doNotContact" OR (st.type = 'email' AND EXISTS (SELECT 1 FROM "crmEmailOptOuts" o WHERE o."tenantId" = ct."tenantId" AND o.email = lower(ct.email)))) AS "doNotContact",
      COALESCE(co.name, ct.company) AS company,
      st.id AS "stepId", st.type, st.subject, st.body,
      (SELECT count(*) FROM "crmSequenceSteps" WHERE "sequenceId" = s.id)::int AS "stepCount",
      EXISTS (
        SELECT 1 FROM "crmActivities" a WHERE a."contactId" = ct.id AND a."createdAt" >= ${e['enrolledAt'] as string}::timestamptz
          AND a.type IN ('email', 'whatsapp', 'sms') AND a.metadata->>'direction' = 'inbound'
          AND COALESCE(a.metadata->>'autoReply', '') <> 'true'
      ) AS replied,
      EXISTS (
        SELECT 1 FROM "crmActivities" a WHERE a."contactId" = ct.id AND a."createdAt" >= ${e['enrolledAt'] as string}::timestamptz
          AND a.type = 'meeting'
      ) AS "meetingBooked"
    FROM "crmSequences" s
    JOIN "crmContacts" ct ON ct.id = ${e['contactId'] as string}
    LEFT JOIN "crmCompanies" co ON co.id = ct."companyId"
    LEFT JOIN "crmSequenceSteps" st ON st."sequenceId" = s.id AND st.position = ${Number(e['currentStep'])}
    WHERE s.id = ${e['sequenceId'] as string}
  `));
  if (!ctx) {
    await finish(e, 'stopped', 'missing');
    return 'stopped';
  }
  if (ctx['doNotContact']) {
    await finish(e, 'stopped', 'do_not_contact');
    return 'stopped';
  }
  if (ctx['stopOnReply'] && ctx['replied']) {
    await finish(e, 'stopped', 'replied');
    return 'stopped';
  }
  if (ctx['stopOnMeeting'] && ctx['meetingBooked']) {
    await finish(e, 'stopped', 'meeting_booked');
    return 'stopped';
  }
  if (!ctx['stepId']) {
    await finish(e, 'completed', null);
    return 'completed';
  }

  const senderName = rowsOf(await sharedDb.execute(sql`
    SELECT "smtpFromName" FROM "tenantSettings" WHERE "tenantId"::text = ${tenantId} LIMIT 1
  `))[0]?.['smtpFromName'];
  const vars = contactVars(ctx, { sender_name: senderName ?? '' });
  const type = String(ctx['type']);
  const subject = renderTemplate(ctx['subject'] as string, vars);
  const body = renderTemplate(ctx['body'] as string, vars);
  const contactId = String(ctx['contactId']);
  const meta = {
    direction: 'outbound',
    sequenceId: e['sequenceId'],
    sequenceName: ctx['sequenceName'],
    stepId: ctx['stepId'],
    enrollmentId: e['id'],
    step: Number(e['currentStep']) + 1,
  };

  let outcome: 'sent' | 'tasks' = 'sent';
  if (type === 'email') {
    if (!ctx['email']) {
    await finish(e, 'stopped', 'missing_email');
    return 'stopped';
  }
    const trackingId = randomUUID();
    const delivery = await senders.email(tenantId, String(ctx['email']), subject, emailHtml(body, contactId, trackingId));
    if (delivery === 'failed') return deliveryFailed(e);
    await logActivity(tenantId, e, 'email', subject, body, { ...meta, delivery, trackingId, opens: 0, clicks: 0 });
  } else if (type === 'whatsapp' || type === 'sms') {
    if (!ctx['phone'] || !phoneKey(ctx['phone'] as string)) {
    await finish(e, 'stopped', 'missing_phone');
    return 'stopped';
  }
    const delivery: Delivery = type === 'whatsapp' ? await senders.whatsapp(tenantId, String(ctx['phone']), body) : 'no_channel';
    if (delivery === 'failed') return deliveryFailed(e);
    if (delivery === 'no_channel') {
      // No connected channel: hand it to the owner as a task instead of dropping it.
      await logTask(tenantId, e, `Send ${type === 'sms' ? 'SMS' : 'WhatsApp'} to ${String(ctx['name'])}`, body, now, meta);
      outcome = 'tasks';
    } else {
      await logActivity(tenantId, e, type, null, body, { ...meta, delivery });
    }
  } else {
    await logTask(tenantId, e, subject || `${type === 'call' ? 'Call' : 'Follow up with'} ${String(ctx['name'])}`, body, now, { ...meta, taskType: type });
    outcome = 'tasks';
  }

  // Advance to the next step, or complete.
  const nextPos = Number(e['currentStep']) + 1;
  const next = rowsOf(await sharedDb.execute(sql`
    SELECT "delayDays" FROM "crmSequenceSteps" WHERE "sequenceId" = ${e['sequenceId'] as string} AND position = ${nextPos}
  `))[0];
  if (!next) {
    await sharedDb.execute(sql`
      UPDATE "crmSequenceEnrollments" SET "currentStep" = ${nextPos}, "stepsSent" = "stepsSent" + 1, failures = 0, status = 'completed',
        "nextRunAt" = NULL, "finishedAt" = now(), "updatedAt" = now()
      WHERE id = ${e['id'] as string}
    `);
  } else {
    const at = scheduleNext(now, Number(next['delayDays']), normalizeWindow(ctx['sendWindow']));
    await sharedDb.execute(sql`
      UPDATE "crmSequenceEnrollments" SET "currentStep" = ${nextPos}, "stepsSent" = "stepsSent" + 1, failures = 0,
        "nextRunAt" = ${at.toISOString()}::timestamptz, "updatedAt" = now()
      WHERE id = ${e['id'] as string}
    `);
  }
  return outcome;
}

const MAX_DELIVERY_FAILURES = 3;

/** Retry after the lease; stop the enrollment after repeated failures. */
async function deliveryFailed(e: Row): Promise<'failed' | 'stopped'> {
  const r = rowsOf(await sharedDb.execute(sql`
    UPDATE "crmSequenceEnrollments" SET failures = failures + 1, "updatedAt" = now()
    WHERE id = ${e['id'] as string} RETURNING failures
  `))[0];
  if (Number(r?.['failures'] ?? 0) >= MAX_DELIVERY_FAILURES) {
    await finish(e, 'stopped', 'delivery_failed');
    return 'stopped';
  }
  return 'failed';
}

async function logActivity(tenantId: string, e: Row, type: string, subject: string | null, body: string, metadata: Row) {
  await sharedDb.execute(sql`
    INSERT INTO "crmActivities" ("tenantId", type, subject, body, "contactId", "dealId", "ownerId", "completedAt", metadata)
    VALUES (${tenantId}, ${type}, ${subject}, ${body}, ${e['contactId'] as string}, ${(e['dealId'] as string) ?? null},
      ${(e['ownerId'] as string) ?? null}, now(), ${JSON.stringify(metadata)}::jsonb)
  `);
}

async function logTask(tenantId: string, e: Row, subject: string, body: string, due: Date, metadata: Row) {
  await sharedDb.execute(sql`
    INSERT INTO "crmActivities" ("tenantId", type, subject, body, "contactId", "dealId", "ownerId", "dueAt", metadata)
    VALUES (${tenantId}, 'task', ${subject}, ${body || null}, ${e['contactId'] as string}, ${(e['dealId'] as string) ?? null},
      ${(e['ownerId'] as string) ?? null}, ${due.toISOString()}::timestamptz, ${JSON.stringify(metadata)}::jsonb)
  `);
}

/**
 * Record an inbound email or WhatsApp message on the matching CRM contact and
 * stop that contact's reply-sensitive sequences. Called from the inbound
 * message worker; returns the contact id it matched, if any.
 */
export async function recordInboundReply(
  tenantId: string,
  channel: 'email' | 'whatsapp' | 'sms',
  sender: string,
  text: string,
): Promise<string | null> {
  const email = channel === 'email' ? (sender.match(/[^\s<>]+@[^\s<>]+/)?.[0] ?? '').toLowerCase() : '';
  const phone = channel !== 'email' ? phoneKey(sender) : '';
  if (!email && !phone) return null;

  const contact = rowsOf(await sharedDb.execute(sql`
    SELECT id FROM "crmContacts"
    WHERE "tenantId" = ${tenantId}
      AND (
        (${email}::text <> '' AND lower(email) = ${email})
        OR (${phone}::text <> '' AND right(regexp_replace(COALESCE(phone, ''), '\\D', '', 'g'), 10) = ${phone})
      )
    ORDER BY "updatedAt" DESC LIMIT 1
  `))[0];
  if (!contact) return null;
  const contactId = String(contact['id']);

  await sharedDb.execute(sql`
    INSERT INTO "crmActivities" ("tenantId", type, subject, body, "contactId", "completedAt", metadata)
    VALUES (${tenantId}, ${channel}, ${channel === 'email' ? 'Email reply received' : 'Message received'},
      ${text.slice(0, 5000)}, ${contactId}, now(), ${JSON.stringify({ direction: 'inbound', sender })}::jsonb)
  `);
  await stopSequencesOnReply(tenantId, contactId);
  return contactId;
}

/** Stop a contact's reply-sensitive sequences that were running when the reply arrived. */
export async function stopSequencesOnReply(tenantId: string, contactId: string, repliedAt = new Date()): Promise<void> {
  await sharedDb.execute(sql`
    UPDATE "crmSequenceEnrollments" e SET status = 'stopped', "stoppedReason" = 'replied', "nextRunAt" = NULL,
      "finishedAt" = now(), "updatedAt" = now()
    FROM "crmSequences" s
    WHERE s.id = e."sequenceId" AND s."stopOnReply"
      AND e."tenantId" = ${tenantId} AND e."contactId" = ${contactId} AND e.status IN ('active', 'paused')
      AND e."enrolledAt" <= ${repliedAt.toISOString()}::timestamptz
  `);
}
