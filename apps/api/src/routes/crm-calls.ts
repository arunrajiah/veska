/** Calling from the CRM (/api/v1/crm-calls) and the addresses that Twilio asks what to do (/hooks/voice). */
import { timingSafeEqual } from 'node:crypto';
import { Hono, type Context } from 'hono';
import { zValidator } from '@hono/zod-validator';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { sharedDb } from '../shared.js';
import type { TenantContext } from '../middleware/tenant-context.js';
import { handleRouteError } from '../lib/api-error.js';
import { connectionFor, twilioSignature, apiPublicUrl } from '../lib/channels.js';
import {
  CallError, addToTimeline, callOf, endCall, incomingCall, lineByKey, lineOf, markRinging, markTalking, phoneOf, recordingAudio, recordingReady,
  removeCall, rowsOf, saveLine, savePhone, startCall, transcriber, voiceUrl, type Line, type Row,
} from '../lib/calls.js';
import { dial, pressToAccept, say, twiml, voicemail } from '../lib/phone.js';

type Vars = { Variables: TenantContext };
type C = Context<Vars>;
export const crmCallsRouter = new Hono<Vars>();

const who = (c: C) => c.get('tenantCtx') as { tenantId: string; identityId: string };
async function guarded(c: C, label: string, fn: () => Promise<Response>): Promise<Response> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof CallError) return c.json({ error: err.message }, err.status);
    return handleRouteError(c, err, label);
  }
}

// ── Setup ─────────────────────────────────────────────────────

crmCallsRouter.get('/settings', (c) => guarded(c, 'GET /crm-calls/settings', async () => {
  const { tenantId, identityId } = who(c);
  const line = await lineOf(tenantId);
  const wa = line ? null : await connectionFor(tenantId, 'whatsapp');
  return c.json({
    line: line && {
      accountSid: line.accountSid, number: line.number, countryCode: line.countryCode, record: line.record, answer: line.answer,
      forwardTo: line.forwardTo, language: line.language, recordNotice: line.recordNotice, greeting: line.greeting,
    },
    myPhone: await phoneOf(tenantId, identityId),
    twilioFromWhatsApp: Boolean(wa),
    transcripts: Boolean(transcriber()),
    publicAddress: apiPublicUrl().startsWith('https://'),
  });
}));

const settings = z.object({
  accountSid: z.string().trim().regex(/^AC[0-9a-zA-Z]{8,64}$/, 'The account SID starts with AC').optional().or(z.literal('')),
  authToken: z.string().trim().max(200).optional(),
  number: z.string().trim().min(5, 'Enter the Twilio phone number').max(40),
  countryCode: z.string().trim().transform((v) => v.replace(/\D/g, '')).pipe(z.string().regex(/^[1-9]\d{0,2}$/, 'Enter a country code such as 1, 44 or 91')),
  record: z.boolean(),
  answer: z.boolean(),
  forwardTo: z.string().trim().max(40).nullish(),
  language: z.string().trim().regex(/^[a-z]{2,3}(-[A-Z0-9]{2,4})?$/, 'Use a language such as en-US or de-DE').default('en-US'),
  recordNotice: z.string().trim().min(5, 'Write a longer recording notice').max(300).default('This call is recorded.'),
  greeting: z.string().trim().min(5, 'Write a longer voicemail greeting').max(500).default('Nobody can take your call right now. Please leave a message after the tone.'),
});
const valid = <T extends z.ZodTypeAny>(schema: T) => zValidator('json', schema, (r, c) => {
  if (!r.success) return c.json({ error: r.error.issues[0]?.message ?? 'Check what you entered' }, 400);
  return undefined;
});

crmCallsRouter.put('/settings', valid(settings), (c) => guarded(c, 'PUT /crm-calls/settings', async () => {
  await saveLine(who(c).tenantId, c.req.valid('json'));
  return c.json({ success: true });
}));

crmCallsRouter.delete('/settings', (c) => guarded(c, 'DELETE /crm-calls/settings', async () => {
  const { tenantId } = who(c);
  const line = await lineOf(tenantId);
  if (!line) return c.json({ error: 'Not set up' }, 404);
  // Stop Twilio from sending calls here. If it cannot be reached, removing the key still ends it.
  if (line.answer) await saveLine(tenantId, { ...line, answer: false }).catch(() => undefined);
  await sharedDb.execute(sql`DELETE FROM "crmPhoneLines" WHERE "tenantId" = ${tenantId}`);
  return c.json({ success: true });
}));

crmCallsRouter.put('/my-phone', valid(z.object({ phone: z.string().max(40) })), (c) => guarded(c, 'PUT /crm-calls/my-phone', async () => {
  const { tenantId, identityId } = who(c);
  return c.json({ phone: await savePhone(tenantId, identityId, c.req.valid('json').phone) });
}));

// ── Calls ─────────────────────────────────────────────────────

const COLUMNS = sql`c.id, c."contactId", c."dealId", c."userId", c.direction, c.number, c.status, c.error, c."startedAt", c."endedAt", c.seconds,
  c."transcriptState", c.summary, c."recordingId" IS NOT NULL AS recorded, ct.name AS "contactName"`;

crmCallsRouter.get('/', (c) => guarded(c, 'GET /crm-calls', async () => {
  const { tenantId, identityId } = who(c);
  const contactId = c.req.query('contactId') ?? null;
  const missedOnly = c.req.query('missed') === 'true';
  const mine = c.req.query('mine') === 'true' ? identityId : null;
  const limit = Math.min(Math.max(Number(c.req.query('limit')) || 50, 1), 200);
  const offset = Math.max(Number(c.req.query('offset')) || 0, 0);
  const rows = rowsOf(await sharedDb.execute(sql`
    SELECT ${COLUMNS} FROM "crmCalls" c LEFT JOIN "crmContacts" ct ON ct.id = c."contactId"
    WHERE c."tenantId" = ${tenantId} AND (${contactId}::text IS NULL OR c."contactId" = ${contactId}) AND (${mine}::text IS NULL OR c."userId" = ${mine})
      AND (${!missedOnly} OR c.status IN ('missed', 'voicemail'))
    ORDER BY c."startedAt" DESC LIMIT ${limit + 1} OFFSET ${offset}
  `));
  return c.json({ calls: rows.slice(0, limit), more: rows.length > limit });
}));

crmCallsRouter.post('/', valid(z.object({ contactId: z.string().nullish(), dealId: z.string().nullish() }).refine((b) => b.contactId || b.dealId, 'Choose a contact or a deal')), (c) => guarded(c, 'POST /crm-calls', async () => {
  const { tenantId, identityId } = who(c);
  const call = await startCall(tenantId, identityId, c.req.valid('json'));
  return c.json({ id: call['id'], status: call['status'], number: call['number'] }, 201);
}));

crmCallsRouter.get('/:id', (c) => guarded(c, 'GET /crm-calls/:id', async () => {
  const row = rowsOf(await sharedDb.execute(sql`
    SELECT ${COLUMNS}, c.transcript FROM "crmCalls" c LEFT JOIN "crmContacts" ct ON ct.id = c."contactId" WHERE c.id = ${c.req.param('id')!} AND c."tenantId" = ${who(c).tenantId}
  `))[0];
  return row ? c.json(row) : c.json({ error: 'Call not found' }, 404);
}));

/** A note on the call, or the contact that an unknown number belongs to. */
crmCallsRouter.patch('/:id', valid(z.object({ note: z.string().trim().min(1).max(5000).optional(), contactId: z.string().optional(), newContactName: z.string().trim().min(1).max(200).optional() })), (c) =>
  guarded(c, 'PATCH /crm-calls/:id', async () => {
    const { tenantId, identityId } = who(c);
    const b = c.req.valid('json');
    let call = await callOf(tenantId, c.req.param('id')!);
    if (!call) return c.json({ error: 'Call not found' }, 404);
    if (b.contactId || b.newContactName) {
      if (call['contactId']) return c.json({ error: 'This call already belongs to a contact' }, 409);
      if (b.newContactName && call['number'] === 'unknown') return c.json({ error: 'The caller hid their number' }, 409);
      const contactId = b.newContactName
        ? String(rowsOf(await sharedDb.execute(sql`
            INSERT INTO "crmContacts" ("tenantId", name, phone, "ownerId", source, "lifecycleStage") VALUES (${tenantId}, ${b.newContactName}, ${call['number'] as string}, ${identityId}, 'phone', 'lead') RETURNING id
          `))[0]!['id'])
        : rowsOf(await sharedDb.execute(sql`SELECT id FROM "crmContacts" WHERE id = ${b.contactId!} AND "tenantId" = ${tenantId}`))[0]?.['id'];
      if (!contactId) return c.json({ error: 'Contact not found' }, 404);
      // Earlier calls from the same number belong to the same person.
      const linked = rowsOf(await sharedDb.execute(sql`
        UPDATE "crmCalls" SET "contactId" = ${String(contactId)} WHERE "tenantId" = ${tenantId} AND "contactId" IS NULL
          AND (id = ${call['id'] as string} OR (number = ${call['number'] as string} AND number <> 'unknown')) RETURNING *
      `));
      for (const row of linked) if (row['endedAt']) await addToTimeline(row);
      call = (await callOf(tenantId, String(call['id'])))!;
    }
    if (b.note) {
      if (!call['endedAt']) return c.json({ error: 'Add the note when the call has ended' }, 409);
      if (!call['activityId']) return c.json({ error: 'Link this call to a contact first' }, 409);
      await sharedDb.execute(sql`
        UPDATE "crmActivities" SET body = CASE WHEN COALESCE(body, '') = '' THEN ${b.note} ELSE body || E'\n\n' || ${b.note} END WHERE id = ${call['activityId'] as string} AND "tenantId" = ${tenantId}
      `);
    }
    return c.json({ success: true, contactId: call['contactId'] });
  }));

crmCallsRouter.get('/:id/recording', (c) => guarded(c, 'GET /crm-calls/:id/recording', async () => {
  const { tenantId } = who(c);
  const call = await callOf(tenantId, c.req.param('id')!);
  const line = await lineOf(tenantId);
  if (!call?.['recordingId'] || !line) return c.json({ error: 'There is no recording of this call' }, 404);
  const audio = await recordingAudio(line, String(call['recordingId']));
  return new Response(audio.body, { headers: { 'Content-Type': 'audio/mpeg', 'Cache-Control': 'private, no-store' } });
}));

crmCallsRouter.delete('/:id', (c) => guarded(c, 'DELETE /crm-calls/:id', async () => {
  await removeCall(who(c).tenantId, c.req.param('id')!);
  return c.json({ success: true });
}));

// ── What Twilio asks ──────────────────────────────────────────

type Hook = { Variables: { line: Line; params: Record<string, string> } };
export const voiceHooksRouter = new Hono<Hook>();
const xml = (c: Context, ...parts: string[]) => c.body(twiml(...parts), 200, { 'Content-Type': 'text/xml; charset=utf-8' });

voiceHooksRouter.use('/:key/*', async (c, next) => {
  const line = await lineByKey(c.req.param('key'));
  if (!line) return c.json({ error: 'Not found' }, 404);
  const params = Object.fromEntries(new URLSearchParams(await c.req.text()));
  const given = Buffer.from(c.req.header('x-twilio-signature') ?? '');
  const real = Buffer.from(twilioSignature(line.token, `${apiPublicUrl()}${new URL(c.req.url).pathname}`, params));
  if (given.length !== real.length || !timingSafeEqual(given, real)) return c.json({ error: 'Invalid signature' }, 401);
  c.set('line', line);
  c.set('params', params);
  return next();
});

const theCall = async (c: Context<Hook>): Promise<Row | null> => callOf(c.get('line').tenantId, c.req.param('id')!);
const ENDED = { completed: 'completed', busy: 'busy', 'no-answer': 'no_answer', failed: 'failed', canceled: 'canceled' } as const;

// Outgoing. The member's own phone answered: wait for a key, then call the customer.
voiceHooksRouter.post('/:key/agent/:id', async (c) => {
  const line = c.get('line');
  const call = await theCall(c);
  if (!call || call['endedAt']) return xml(c, '<Hangup/>');
  return xml(c, pressToAccept(line, `Call to ${String(call['contactName'] ?? 'your contact')}. Press any key to connect.`, voiceUrl(line, `connect/${String(call['id'])}`)));
});

voiceHooksRouter.post('/:key/connect/:id', async (c) => {
  const line = c.get('line');
  const call = await theCall(c);
  if (!call || call['endedAt']) return xml(c, '<Hangup/>');
  const id = String(call['id']);
  await markRinging(id);
  return xml(c, dial({
    to: String(call['number']), from: line.number, seconds: 40, action: voiceUrl(line, `dialed/${id}`), events: voiceUrl(line, `leg/${id}`),
    ...(line.record ? { before: voiceUrl(line, 'notice'), recording: voiceUrl(line, `recording/${id}`) } : {}),
  }));
});

// The person who was called hears this before they are connected.
voiceHooksRouter.post('/:key/notice', (c) => xml(c, say(c.get('line'), c.get('line').recordNotice)));

voiceHooksRouter.post('/:key/leg/:id', async (c) => {
  const p = c.get('params');
  const id = c.req.param('id');
  if (p['CallStatus'] === 'in-progress') await markTalking(c.get('line').tenantId, id);
  const end = ENDED[p['CallStatus'] as keyof typeof ENDED];
  if (end) await endCall(c.get('line').tenantId, id, end === 'canceled' ? 'no_answer' : end, Number(p['CallDuration']));
  return c.body(null, 204);
});

voiceHooksRouter.post('/:key/dialed/:id', async (c) => {
  const p = c.get('params');
  const end = ENDED[p['DialCallStatus'] as keyof typeof ENDED];
  if (end) await endCall(c.get('line').tenantId, c.req.param('id'), end === 'canceled' ? 'no_answer' : end, Number(p['DialCallDuration']));
  return end === 'completed' ? xml(c, '<Hangup/>') : xml(c, say(c.get('line'), end === 'busy' ? 'The line is busy.' : 'There was no answer.'), '<Hangup/>');
});

// The member's own leg ended.
voiceHooksRouter.post('/:key/status/:id', async (c) => {
  const p = c.get('params');
  const call = await theCall(c);
  const end = ENDED[p['CallStatus'] as keyof typeof ENDED];
  if (call && end && !call['endedAt']) {
    if (call['status'] === 'dialing') await endCall(c.get('line').tenantId, String(call['id']), end === 'failed' ? 'failed' : 'canceled', 0, end === 'failed' ? 'Your own phone could not be reached' : 'You did not pick up or press a key');
    else await endCall(c.get('line').tenantId, String(call['id']), call['status'] === 'talking' ? 'completed' : 'no_answer', (Date.now() - new Date(String(call['answeredAt'] ?? Date.now())).getTime()) / 1000);
  }
  return c.body(null, 204);
});

// Incoming.
voiceHooksRouter.post('/:key/incoming', async (c) => {
  const line = c.get('line');
  const p = c.get('params');
  const call = await incomingCall(line, String(p['CallSid']), String(p['From'] ?? ''));
  const id = String(call['id']);
  const phone = (await phoneOf(line.tenantId, call['userId'] as string | null)) ?? line.forwardTo;
  // Calling yourself back on the same phone would only ring busy.
  if (!phone || phone === call['number']) return xml(c, voicemail(line, line.greeting, voiceUrl(line, `voicemail/${id}`), voiceUrl(line, `recording/${id}`)));
  return xml(c, ...(line.record ? [say(line, line.recordNotice)] : []), dial({
    to: phone, from: line.number, seconds: 22, action: voiceUrl(line, `after/${id}`), before: voiceUrl(line, `screen/${id}`),
    ...(line.record ? { recording: voiceUrl(line, `recording/${id}`) } : {}),
  }));
});

voiceHooksRouter.post('/:key/screen/:id', async (c) => {
  const line = c.get('line');
  const call = await theCall(c);
  if (!call) return xml(c, '<Hangup/>');
  return xml(c, pressToAccept(line, `Call from ${String(call['contactName'] ?? 'an unknown number')}. Press any key to answer.`, voiceUrl(line, `accept/${String(call['id'])}`)));
});

voiceHooksRouter.post('/:key/accept/:id', async (c) => {
  const call = await theCall(c);
  if (!call) return xml(c, '<Hangup/>');
  await markTalking(c.get('line').tenantId, String(call['id']));
  return xml(c);
});

voiceHooksRouter.post('/:key/after/:id', async (c) => {
  const line = c.get('line');
  const call = await theCall(c);
  if (!call) return xml(c, '<Hangup/>');
  const id = String(call['id']);
  // Twilio also reports "completed" when a voicemail box picked up and nobody pressed a key.
  if (!call['answeredAt']) return xml(c, voicemail(line, line.greeting, voiceUrl(line, `voicemail/${id}`), voiceUrl(line, `recording/${id}`)));
  await endCall(line.tenantId, id, 'completed', Number(c.get('params')['DialCallDuration']));
  return xml(c, '<Hangup/>');
});

voiceHooksRouter.post('/:key/voicemail/:id', async (c) => {
  const seconds = Number(c.get('params')['RecordingDuration']) || 0;
  await endCall(c.get('line').tenantId, c.req.param('id'), seconds > 1 ? 'voicemail' : 'missed');
  return xml(c, '<Hangup/>');
});

// The caller hung up. This is the only report when they do so while it rings.
voiceHooksRouter.post('/:key/ended', async (c) => {
  const line = c.get('line');
  const call = rowsOf(await sharedDb.execute(sql`
    SELECT id, "answeredAt", "recordingId" FROM "crmCalls" WHERE "providerId" = ${String(c.get('params')['CallSid'])} AND "tenantId" = ${line.tenantId} AND "endedAt" IS NULL
  `))[0];
  if (call) {
    const talked = call['answeredAt'] ? (Date.now() - new Date(String(call['answeredAt'])).getTime()) / 1000 : 0;
    await endCall(line.tenantId, String(call['id']), call['answeredAt'] ? 'completed' : call['recordingId'] ? 'voicemail' : 'missed', talked);
  }
  return c.body(null, 204);
});

voiceHooksRouter.post('/:key/recording/:id', async (c) => {
  const p = c.get('params');
  // An unanswered screening call can leave an empty recording behind.
  if ((p['RecordingStatus'] ?? 'completed') === 'completed' && Number(p['RecordingDuration']) > 1) await recordingReady(c.get('line').tenantId, c.req.param('id'), String(p['RecordingSid']));
  return c.body(null, 204);
});
