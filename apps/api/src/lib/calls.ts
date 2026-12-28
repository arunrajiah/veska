/**
 * Calling. Veska rings the member's own phone first and then connects the customer, so no
 * headset or browser permission is needed. Every call becomes an activity on the timeline.
 * Recordings stay at Twilio: only their id is stored, and they are played through the API.
 */
import { randomBytes } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { sharedDb, sharedQueueService } from '../shared.js';
import { apiPublicUrl, connectionFor } from './channels.js';
import { extractMeetingNotes, loadContext } from './crm-ai.js';
import { notifyEvent } from './notify.js';
import { toE164 } from './phone.js';
import { decryptSecret, encryptSecret } from './secrets.js';

export type Row = Record<string, unknown>;
export const rowsOf = (r: unknown): Row[] => (r as { rows?: Row[] }).rows ?? (r as Row[]) ?? [];

export class CallError extends Error {
  constructor(message: string, readonly status: 400 | 404 | 409 | 422 | 502 = 422) {
    super(message);
  }
}

export interface Line {
  tenantId: string;
  accountSid: string;
  token: string;
  number: string;
  countryCode: string;
  webhookKey: string;
  record: boolean;
  answer: boolean;
  forwardTo: string | null;
  language: string;
  recordNotice: string;
  greeting: string;
}

const toLine = (r: Row | undefined): Line | null =>
  r ? ({ ...r, token: decryptSecret(String(r['tokenEncrypted'])) } as unknown as Line) : null;

export const lineOf = async (tenantId: string) =>
  toLine(rowsOf(await sharedDb.execute(sql`SELECT * FROM "crmPhoneLines" WHERE "tenantId" = ${tenantId}`))[0]);
export const lineByKey = async (key: string) =>
  /^[0-9a-f]{48}$/.test(key) ? toLine(rowsOf(await sharedDb.execute(sql`SELECT * FROM "crmPhoneLines" WHERE "webhookKey" = ${key}`))[0]) : null;

export const voiceUrl = (line: Pick<Line, 'webhookKey'>, path: string) => `${apiPublicUrl()}/hooks/voice/${line.webhookKey}/${path}`;

// ── Talking to Twilio ─────────────────────────────────────────

const account = (sid: string) => `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(sid)}`;
const auth = (sid: string, token: string) => ({ Authorization: `Basic ${Buffer.from(`${sid}:${token}`).toString('base64')}` });

async function twilio(l: Pick<Line, 'accountSid' | 'token'>, path: string, form?: Record<string, string>, method = form ? 'POST' : 'GET'): Promise<Row> {
  let res: Response;
  try {
    res = await fetch(`${account(l.accountSid)}${path}`, {
      method, headers: auth(l.accountSid, l.token), ...(form ? { body: new URLSearchParams(form) } : {}), signal: AbortSignal.timeout(15_000),
    });
  } catch {
    throw new CallError('Twilio could not be reached. Try again in a moment.', 502);
  }
  const data = (await res.json().catch(() => ({}))) as Row;
  if (!res.ok) throw new CallError(`Twilio refused: ${String(data['message'] ?? `HTTP ${res.status}`)}`, 502);
  return data;
}

export interface LineInput {
  accountSid?: string;
  authToken?: string;
  number: string;
  countryCode: string;
  record: boolean;
  answer: boolean;
  forwardTo?: string | null;
  language: string;
  recordNotice: string;
  greeting: string;
}

/** Checks the details with Twilio before saving. An empty token keeps the saved one, or takes the one of the WhatsApp channel. */
export async function saveLine(tenantId: string, i: LineInput): Promise<void> {
  const saved = await lineOf(tenantId);
  const wa = saved || i.authToken ? null : (await connectionFor(tenantId, 'whatsapp'))?.credentials;
  const accountSid = i.accountSid || saved?.accountSid || wa?.['accountSid'];
  // A saved token belongs to its own account and must not be sent for another one.
  const token = i.authToken || (saved?.accountSid === accountSid ? saved?.token : undefined) || (wa?.['accountSid'] === accountSid ? wa?.['authToken'] : undefined);
  if (!accountSid || !token) throw new CallError('Enter the account SID and the auth token from the Twilio console', 400);
  const number = toE164(i.number, i.countryCode);
  if (!number) throw new CallError('This is not a complete phone number', 400);
  const forwardTo = i.forwardTo ? toE164(i.forwardTo, i.countryCode) : null;
  if (i.forwardTo && !forwardTo) throw new CallError('The phone for incoming calls is not a complete number', 400);
  if (forwardTo === number) throw new CallError('Incoming calls cannot be forwarded to the same number', 400);
  if (!apiPublicUrl().startsWith('https://')) throw new CallError('Calling needs a public https address for this server. Set API_PUBLIC_URL first.', 409);

  const l = { accountSid, token };
  const found = ((await twilio(l, `/IncomingPhoneNumbers.json?PhoneNumber=${encodeURIComponent(number)}`))['incoming_phone_numbers'] as Row[] | undefined)?.[0];
  if (!found) throw new CallError(`${number} is not a phone number of this Twilio account`);
  const webhookKey = saved?.webhookKey ?? randomBytes(24).toString('hex');
  const numberPath = `/IncomingPhoneNumbers/${encodeURIComponent(String(found['sid']))}.json`;
  if (i.answer) {
    await twilio(l, numberPath, {
      VoiceUrl: voiceUrl({ webhookKey }, 'incoming'), VoiceMethod: 'POST', StatusCallback: voiceUrl({ webhookKey }, 'ended'), StatusCallbackMethod: 'POST',
    });
  } else if (saved?.answer && String(found['voice_url'] ?? '') === voiceUrl({ webhookKey }, 'incoming')) {
    // Only take back what Veska itself had set.
    await twilio(l, numberPath, { VoiceUrl: '', StatusCallback: '' });
  }
  await sharedDb.execute(sql`
    INSERT INTO "crmPhoneLines" ("tenantId", "accountSid", "tokenEncrypted", number, "countryCode", "webhookKey", record, answer, "forwardTo", language, "recordNotice", greeting)
    VALUES (${tenantId}, ${accountSid}, ${encryptSecret(token)}, ${number}, ${i.countryCode}, ${webhookKey}, ${i.record}, ${i.answer}, ${forwardTo}, ${i.language}, ${i.recordNotice}, ${i.greeting})
    ON CONFLICT ("tenantId") DO UPDATE SET "accountSid" = EXCLUDED."accountSid", "tokenEncrypted" = EXCLUDED."tokenEncrypted", number = EXCLUDED.number,
      "countryCode" = EXCLUDED."countryCode", record = EXCLUDED.record, answer = EXCLUDED.answer, "forwardTo" = EXCLUDED."forwardTo", language = EXCLUDED.language,
      "recordNotice" = EXCLUDED."recordNotice", greeting = EXCLUDED.greeting, "updatedAt" = now()
  `);
}

// ── Phones and contacts ───────────────────────────────────────

export const phoneOf = async (tenantId: string, userId: string | null): Promise<string | null> =>
  userId ? ((rowsOf(await sharedDb.execute(sql`SELECT phone FROM "crmUserPhones" WHERE "tenantId" = ${tenantId} AND "userId" = ${userId}`))[0]?.['phone'] as string | undefined) ?? null) : null;

export async function savePhone(tenantId: string, userId: string, raw: string): Promise<string | null> {
  const line = await lineOf(tenantId);
  if (!raw.trim()) {
    await sharedDb.execute(sql`DELETE FROM "crmUserPhones" WHERE "tenantId" = ${tenantId} AND "userId" = ${userId}`);
    return null;
  }
  const phone = toE164(raw, line?.countryCode ?? '');
  if (!phone || (!line && !raw.trim().startsWith('+'))) throw new CallError('Enter the number with its country code, for example +44 20 7946 0000', 400);
  if (phone === line?.number) throw new CallError('This is the company number. Enter the phone you answer yourself.', 400);
  await sharedDb.execute(sql`
    INSERT INTO "crmUserPhones" ("tenantId", "userId", phone) VALUES (${tenantId}, ${userId}, ${phone})
    ON CONFLICT ("tenantId", "userId") DO UPDATE SET phone = EXCLUDED.phone
  `);
  return phone;
}

export async function contactByPhone(line: Line, number: string): Promise<Row | null> {
  const tail = number.replace(/\D/g, '').slice(-6);
  const near = rowsOf(await sharedDb.execute(sql`
    SELECT id, name, phone, "ownerId" FROM "crmContacts"
    WHERE "tenantId" = ${line.tenantId} AND regexp_replace(COALESCE(phone, ''), '\\D', '', 'g') LIKE ${`%${tail}`}
    ORDER BY "updatedAt" DESC LIMIT 200
  `));
  return near.find((r) => toE164(r['phone'], line.countryCode) === number) ?? null;
}

// ── Calls ─────────────────────────────────────────────────────

export const callOf = async (tenantId: string, id: string): Promise<Row | null> =>
  rowsOf(await sharedDb.execute(sql`
    SELECT c.*, ct.name AS "contactName", ct."ownerId" FROM "crmCalls" c LEFT JOIN "crmContacts" ct ON ct.id = c."contactId"
    WHERE c.id = ${id} AND c."tenantId" = ${tenantId}
  `))[0] ?? null;

export async function startCall(tenantId: string, userId: string, o: { contactId?: string | null; dealId?: string | null }): Promise<Row> {
  const line = await lineOf(tenantId);
  if (!line) throw new CallError('Calling is not set up yet. An administrator can do that under CRM, Calls.', 409);
  const deal = o.dealId ? rowsOf(await sharedDb.execute(sql`SELECT "contactId" FROM "crmDeals" WHERE id = ${o.dealId} AND "tenantId" = ${tenantId}`))[0] : undefined;
  if (o.dealId && !deal) throw new CallError('Deal not found', 404);
  const contactId = o.contactId || (deal?.['contactId'] as string | null | undefined);
  if (!contactId) throw new CallError('This deal has no contact to call', 409);
  const contact = rowsOf(await sharedDb.execute(sql`SELECT id, name, phone, "doNotContact" FROM "crmContacts" WHERE id = ${contactId} AND "tenantId" = ${tenantId}`))[0];
  if (!contact) throw new CallError('Contact not found', 404);
  if (contact['doNotContact']) throw new CallError('This contact asked not to be contacted', 409);
  const to = toE164(contact['phone'], line.countryCode);
  if (!to) throw new CallError('This contact has no complete phone number');
  const mine = await phoneOf(tenantId, userId);
  if (!mine) throw new CallError('Enter your own phone number first, under CRM, Calls. Veska rings it and then connects the customer.', 409);
  if (mine === to) throw new CallError('This contact has the same number as you');

  // One call at a time for each person, also when the button is clicked twice.
  const call = await sharedDb.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`call:${tenantId}:${userId}`}))`);
    const busy = rowsOf(await tx.execute(sql`
      SELECT 1 FROM "crmCalls" WHERE "tenantId" = ${tenantId} AND "userId" = ${userId} AND direction = 'out' AND "endedAt" IS NULL
        AND "startedAt" > now() - CASE WHEN status = 'talking' THEN interval '4 hours' ELSE interval '3 minutes' END
    `));
    if (busy.length) throw new CallError('You already have a call in progress', 409);
    return rowsOf(await tx.execute(sql`
      INSERT INTO "crmCalls" ("tenantId", "contactId", "dealId", "userId", direction, number)
      VALUES (${tenantId}, ${contactId}, ${o.dealId ?? null}, ${userId}, 'out', ${to}) RETURNING *
    `))[0]!;
  });
  const id = String(call['id']);
  try {
    const r = await twilio(line, '/Calls.json', {
      To: mine, From: line.number, Timeout: '25',
      Url: voiceUrl(line, `agent/${id}`), StatusCallback: voiceUrl(line, `status/${id}`),
    });
    await sharedDb.execute(sql`UPDATE "crmCalls" SET "providerId" = ${String(r['sid'])} WHERE id = ${id}`);
  } catch (err) {
    await sharedDb.execute(sql`UPDATE "crmCalls" SET status = 'failed', "endedAt" = now(), error = ${err instanceof Error ? err.message : String(err)} WHERE id = ${id}`);
    throw err;
  }
  return call;
}

/** A new incoming call. Twilio repeats a request that it got no answer to, which must not make two calls. */
export async function incomingCall(line: Line, sid: string, from: string): Promise<Row> {
  const number = /^\+?\d{4,15}$/.test(from) ? toE164(from, line.countryCode) : null;
  const contact = number ? await contactByPhone(line, number) : null;
  const ins = rowsOf(await sharedDb.execute(sql`
    INSERT INTO "crmCalls" ("tenantId", "contactId", "userId", direction, number, "providerId", status)
    VALUES (${line.tenantId}, ${(contact?.['id'] as string) ?? null}, ${(contact?.['ownerId'] as string) ?? null}, 'in', ${number ?? 'unknown'}, ${sid}, 'ringing')
    ON CONFLICT ("providerId") DO NOTHING RETURNING id
  `))[0];
  const id = ins?.['id'] ?? rowsOf(await sharedDb.execute(sql`SELECT id FROM "crmCalls" WHERE "providerId" = ${sid} AND "tenantId" = ${line.tenantId}`))[0]?.['id'];
  if (!id) throw new CallError('Call not found', 404);
  return (await callOf(line.tenantId, String(id)))!;
}

export async function markRinging(id: string): Promise<void> {
  await sharedDb.execute(sql`UPDATE "crmCalls" SET status = 'ringing' WHERE id = ${id} AND status = 'dialing'`);
}
export async function markTalking(tenantId: string, id: string): Promise<void> {
  await sharedDb.execute(sql`UPDATE "crmCalls" SET status = 'talking', "answeredAt" = COALESCE("answeredAt", now()) WHERE id = ${id} AND "tenantId" = ${tenantId} AND "endedAt" IS NULL`);
}

type End = 'completed' | 'no_answer' | 'busy' | 'canceled' | 'failed' | 'missed' | 'voicemail';
const OUTCOME: Record<End, string> = {
  completed: 'Answered', no_answer: 'No answer', busy: 'Busy', canceled: 'Not connected', failed: 'Failed', missed: 'Missed', voicemail: 'Left a voicemail',
};

/** Ends a call once: Twilio reports the end of each leg, in any order. */
export async function endCall(tenantId: string, id: string, status: End, seconds = 0, error: string | null = null): Promise<void> {
  const call = rowsOf(await sharedDb.execute(sql`
    UPDATE "crmCalls" SET status = ${status}, "endedAt" = now(), error = ${error},
      seconds = CASE WHEN ${status} = 'completed' THEN GREATEST(${Math.max(0, Math.round(seconds) || 0)}::int, 0) ELSE 0 END
    WHERE id = ${id} AND "tenantId" = ${tenantId} AND "endedAt" IS NULL RETURNING *
  `))[0];
  if (!call) return;
  // Nobody was called when the member did not pick up, so there is nothing to put on the timeline.
  if (status === 'canceled' && call['direction'] === 'out') return;
  await addToTimeline(call);
  if (call['direction'] === 'in' && status !== 'completed') await missed(call);
}

export async function addToTimeline(call: Row): Promise<void> {
  if (!call['contactId'] || call['activityId']) return;
  const seconds = Number(call['seconds']);
  const outcome = OUTCOME[call['status'] as End] ?? String(call['status']);
  const activity = rowsOf(await sharedDb.execute(sql`
    INSERT INTO "crmActivities" ("tenantId", type, subject, body, "contactId", "dealId", "ownerId", "completedAt", outcome, "durationMinutes", metadata)
    VALUES (${call['tenantId'] as string}, 'call', ${`${call['direction'] === 'in' ? 'Incoming' : 'Outgoing'} call: ${outcome.toLowerCase()}`}, ${(call['summary'] as string) ?? null},
      ${call['contactId'] as string}, ${(call['dealId'] as string) ?? null}, ${(call['userId'] as string) ?? null}, now(), ${outcome},
      ${seconds ? Math.ceil(seconds / 60) : null}, ${JSON.stringify({ callId: call['id'], direction: call['direction'] === 'in' ? 'inbound' : 'outbound' })}::jsonb)
    RETURNING id
  `))[0]!;
  await sharedDb.execute(sql`UPDATE "crmCalls" SET "activityId" = ${String(activity['id'])} WHERE id = ${call['id'] as string}`);
}

async function missed(call: Row): Promise<void> {
  const tenantId = String(call['tenantId']);
  const name = rowsOf(await sharedDb.execute(sql`SELECT name FROM "crmContacts" WHERE id = ${(call['contactId'] as string) ?? null}`))[0]?.['name'];
  const who = String(name ?? call['number']);
  if (call['contactId']) {
    await sharedDb.execute(sql`
      INSERT INTO "crmActivities" ("tenantId", type, subject, "contactId", "ownerId", "dueAt", metadata)
      VALUES (${tenantId}, 'task', ${`Call back ${who}`}, ${call['contactId'] as string}, ${(call['userId'] as string) ?? null}, now(), ${JSON.stringify({ callId: call['id'] })}::jsonb)
    `);
  }
  await notifyEvent(tenantId, 'crm.missed_call', {
    title: `Missed call from ${who}`, text: 'Open the call list to call back, or to hear the voicemail if there is one.', link: '/dashboard/crm/calls',
  }).catch((err: unknown) => console.error('[calls] notification failed:', err));
  await sharedQueueService.enqueue('workflow.trigger', { tenantId, workflowName: 'call_missed', context: { contactId: call['contactId'] ?? undefined, number: call['number'] } } as never).catch(() => undefined);
}

/** Calls whose end was never reported, for example because the server was down. */
export async function closeLostCalls(): Promise<void> {
  const lost = rowsOf(await sharedDb.execute(sql`
    SELECT id, "tenantId", direction, status FROM "crmCalls"
    WHERE "endedAt" IS NULL AND "startedAt" < now() - CASE WHEN status = 'talking' THEN interval '4 hours' ELSE interval '15 minutes' END LIMIT 200
  `));
  for (const c of lost) await endCall(String(c['tenantId']), String(c['id']), c['status'] === 'talking' ? 'completed' : c['direction'] === 'in' ? 'missed' : 'failed', 0, 'The end of this call was not reported');
}

// ── Recordings ────────────────────────────────────────────────

/** Any OpenAI-compatible server works, also one that runs on your own machine. Audio is only sent when this is set. */
export function transcriber(): { url: string; key: string | null; model: string } | null {
  const base = process.env['TRANSCRIPTION_BASE_URL'];
  const key = process.env['TRANSCRIPTION_API_KEY'] || null;
  if (!base && !key) return null;
  return { url: `${(base || 'https://api.openai.com/v1').replace(/\/+$/, '')}/audio/transcriptions`, key, model: process.env['TRANSCRIPTION_MODEL'] || 'whisper-1' };
}

export async function recordingReady(tenantId: string, id: string, sid: string): Promise<void> {
  if (!/^RE[0-9a-zA-Z]{8,64}$/.test(sid)) return;
  const row = rowsOf(await sharedDb.execute(sql`
    UPDATE "crmCalls" SET "recordingId" = ${sid}, "transcriptState" = ${transcriber() ? 'waiting' : 'none'}, "transcriptAt" = now()
    WHERE id = ${id} AND "tenantId" = ${tenantId} AND "recordingId" IS NULL RETURNING id
  `))[0];
  if (!row) return;
  // The caller hung up, which is reported before the voicemail is ready.
  const late = rowsOf(await sharedDb.execute(sql`UPDATE "crmCalls" SET status = 'voicemail' WHERE id = ${id} AND direction = 'in' AND status = 'missed' RETURNING "activityId"`))[0];
  if (late) await sharedDb.execute(sql`UPDATE "crmActivities" SET outcome = ${OUTCOME.voicemail}, subject = 'Incoming call: left a voicemail' WHERE id = ${(late['activityId'] as string) ?? null}`);
  void transcribeWaiting(id).catch((err: unknown) => console.error('[calls] transcription failed:', err));
}

export async function recordingAudio(line: Line, sid: string): Promise<Response> {
  const res = await fetch(`${account(line.accountSid)}/Recordings/${encodeURIComponent(sid)}.mp3`, { headers: auth(line.accountSid, line.token), signal: AbortSignal.timeout(60_000) });
  if (!res.ok) throw new CallError(res.status === 404 ? 'This recording no longer exists at Twilio' : 'The recording could not be loaded', res.status === 404 ? 404 : 502);
  return res;
}

/** Deletes the call here and its recording at Twilio. */
export async function removeCall(tenantId: string, id: string): Promise<void> {
  const call = await callOf(tenantId, id);
  if (!call) throw new CallError('Call not found', 404);
  if (!call['endedAt']) throw new CallError('This call is still going on', 409);
  const line = await lineOf(tenantId);
  if (call['recordingId']) {
    if (!line) throw new CallError('Connect the phone number again first, so that the recording at Twilio can be deleted too', 409);
    const res = await fetch(`${account(line.accountSid)}/Recordings/${encodeURIComponent(String(call['recordingId']))}.json`, {
      method: 'DELETE', headers: auth(line.accountSid, line.token), signal: AbortSignal.timeout(15_000),
    }).catch(() => null);
    if (!res || (!res.ok && res.status !== 404)) throw new CallError('Twilio did not delete the recording. Nothing was deleted.', 502);
  }
  await sharedDb.execute(sql`DELETE FROM "crmActivities" WHERE id = ${(call['activityId'] as string) ?? null} AND "tenantId" = ${tenantId}`);
  await sharedDb.execute(sql`DELETE FROM "crmCalls" WHERE id = ${id} AND "tenantId" = ${tenantId}`);
}

async function transcribe(call: Row, t: NonNullable<ReturnType<typeof transcriber>>): Promise<string> {
  const line = await lineOf(String(call['tenantId']));
  if (!line) throw new Error('The phone line was removed');
  const audio = await (await recordingAudio(line, String(call['recordingId']))).arrayBuffer();
  if (audio.byteLength > 25_000_000) throw new CallError('The recording is too long to transcribe');
  const form = new FormData();
  form.set('file', new Blob([audio], { type: 'audio/mpeg' }), 'call.mp3');
  form.set('model', t.model);
  form.set('response_format', 'json');
  const res = await fetch(t.url, { method: 'POST', headers: t.key ? { Authorization: `Bearer ${t.key}` } : {}, body: form, signal: AbortSignal.timeout(300_000) });
  if (!res.ok) throw new Error(`The transcription service answered ${res.status}`);
  return String(((await res.json()) as Row)['text'] ?? '').trim();
}

/** Turns recordings into text, a summary and tasks. Failed ones are tried five times. */
export async function transcribeWaiting(onlyId: string | null = null): Promise<number> {
  const t = transcriber();
  if (!t) return 0;
  const calls = rowsOf(await sharedDb.execute(sql`
    UPDATE "crmCalls" SET "transcriptState" = 'working', "transcriptAt" = now() + interval '15 minutes', "transcriptTries" = "transcriptTries" + 1
    WHERE id IN (
      SELECT id FROM "crmCalls" WHERE "transcriptState" IN ('waiting', 'working') AND "transcriptAt" <= now() AND (${onlyId}::text IS NULL OR id = ${onlyId})
      ORDER BY "transcriptAt" LIMIT 10 FOR UPDATE SKIP LOCKED
    ) RETURNING *
  `));
  let done = 0;
  for (const call of calls) {
    const id = String(call['id']);
    try {
      const text = (call['transcript'] as string | null) ?? (await transcribe(call, t));
      await sharedDb.execute(sql`UPDATE "crmCalls" SET transcript = ${text} WHERE id = ${id}`);
      await summarizeCall({ ...call, transcript: text });
      done++;
    } catch (err) {
      console.error(`[calls] transcript of ${id} failed:`, err instanceof Error ? err.message : err);
      await sharedDb.execute(sql`
        UPDATE "crmCalls" SET "transcriptState" = CASE WHEN "transcriptTries" >= 5 OR ${err instanceof CallError && err.status !== 502} THEN 'failed' ELSE 'waiting' END,
          "transcriptAt" = now() + interval '5 minutes' * power(2, "transcriptTries") WHERE id = ${id}
      `);
    }
  }
  return done;
}

async function summarizeCall(call: Row): Promise<void> {
  const tenantId = String(call['tenantId']);
  const id = String(call['id']);
  const text = String(call['transcript'] ?? '');
  // Nothing worth a summary: a few words, or silence.
  if (text.length < 40) {
    await sharedDb.execute(sql`UPDATE "crmCalls" SET "transcriptState" = 'done', summary = ${text || null} WHERE id = ${id}`);
    await sharedDb.execute(sql`UPDATE "crmActivities" SET body = ${text || null} WHERE body IS NULL AND id = (SELECT "activityId" FROM "crmCalls" WHERE id = ${id})`);
    return;
  }
  const ctx = (await loadContext(tenantId, { contactId: call['contactId'] as string | null, dealId: call['dealId'] as string | null })) ?? { activities: [], openTasks: [] };
  const notes = await extractMeetingNotes(tenantId, ctx, text);
  const body = [notes.summary, notes.decisions.length ? `\nDecisions:\n- ${notes.decisions.join('\n- ')}` : ''].join('');
  await sharedDb.transaction(async (tx) => {
    // The call may have been given a contact, or its timeline entry, in the meantime.
    const now = rowsOf(await tx.execute(sql`
      UPDATE "crmCalls" SET "transcriptState" = 'done', summary = ${body} WHERE id = ${id} AND "transcriptState" = 'working' RETURNING "contactId", "dealId", "userId", "activityId"
    `))[0];
    if (!now) return;
    await tx.execute(sql`UPDATE "crmActivities" SET body = CASE WHEN COALESCE(body, '') = '' THEN ${body} ELSE body || E'\n\n' || ${body} END WHERE id = ${(now['activityId'] as string) ?? null}`);
    if (!now['contactId'] || !notes.actionItems.length) return;
    await tx.execute(sql`
      INSERT INTO "crmActivities" ("tenantId", type, subject, "contactId", "dealId", "ownerId", "dueAt", metadata)
      SELECT ${tenantId}, 'task', x->>'task', ${now['contactId'] as string}, ${(now['dealId'] as string) ?? null}, ${(now['userId'] as string) ?? null},
        now() + make_interval(days => (x->>'dueInDays')::int), ${JSON.stringify({ ai: true, kind: 'action_item', callId: id })}::jsonb
      FROM jsonb_array_elements(${JSON.stringify(notes.actionItems)}::jsonb) x
    `);
  });
}
