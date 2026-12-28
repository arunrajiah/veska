// Meeting scheduler: public booking pages ("book a time with me"). Available
// slots come from the page's working hours minus the owner's existing CRM
// meetings. A booking creates or matches the contact, logs a meeting activity
// (which stops reply-sensitive sequences), and emails a calendar invite link.
//
// Session API: /api/v1/crm-scheduler. Public: /forms/book/:key.

import { Hono, type Context } from 'hono';
import { sql } from 'drizzle-orm';
import { sharedDb, sharedQueueService } from '../shared.js';
import type { TenantContext } from '../middleware/tenant-context.js';
import { handleRouteError } from '../lib/api-error.js';
import { computeSlots, isBookable, icsEvent, type BookingRules, type Busy } from '../lib/scheduling.js';
import { normalizeWindow, publicBase, trackingSignature, verifyTracking } from '../lib/sequences.js';
import { addToCalendars, calendarBusy, feedAddress, readCalendar, refreshCalendar } from '../lib/calendars.js';
import { dropIfUnused } from '../lib/connections.js';
import { encryptSecret } from '../lib/secrets.js';
import { sendEmail } from '../workers/email-worker.js';

export const crmSchedulerRouter = new Hono<{ Variables: TenantContext }>();
export const publicBookingRouter = new Hono();

type Row = Record<string, unknown>;
type C = Context<{ Variables: TenantContext }>;
const rowsOf = (r: unknown): Row[] => ((r as { rows?: Row[] }).rows ?? (r as Row[])) ?? [];
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
export const bookingUrl = (key: string) => `${publicBase()}/forms/book/${key}`;

const wrap = (label: string, fn: (c: C) => Promise<Response>) => async (c: C) => {
  try {
    return await fn(c);
  } catch (err) {
    return handleRouteError(c, err, label);
  }
};

async function body(c: Context): Promise<Row> {
  try {
    const b = await c.req.json<Row>();
    return b && typeof b === 'object' ? b : {};
  } catch {
    return {};
  }
}

const rulesOf = (p: Row): BookingRules => ({
  availability: p['availability'],
  durationMinutes: Number(p['durationMinutes']),
  bufferMinutes: Number(p['bufferMinutes']),
  minNoticeHours: Number(p['minNoticeHours']),
  maxDaysAhead: Number(p['maxDaysAhead']),
});

/** The owner's CRM meetings and what their connected calendars say, as busy intervals. */
async function busyFor(tenantId: string, ownerId: string, horizonDays: number): Promise<Busy[]> {
  const [meetings, external] = await Promise.all([
    sharedDb.execute(sql`
      SELECT "dueAt", COALESCE("durationMinutes", 30) AS minutes FROM "crmActivities"
      WHERE "tenantId" = ${tenantId} AND "ownerId" = ${ownerId} AND type = 'meeting' AND "completedAt" IS NULL
        AND "dueAt" BETWEEN now() - interval '1 day' AND now() + make_interval(days => ${horizonDays + 1}::int)
    `),
    calendarBusy(tenantId, ownerId, 60),
  ]);
  return [...rowsOf(meetings).map((r) => {
    const start = new Date(r['dueAt'] as string);
    return { start, end: new Date(start.getTime() + Number(r['minutes']) * 60_000) };
  }), ...external];
}

// ── Booking pages (session) ───────────────────────────────────

function validatePage(b: Row, creating: boolean): string | null {
  if (creating && !String(b['name'] ?? '').trim()) return 'name is required';
  const int = (k: string, lo: number, hi: number) => {
    const v = b[k];
    if (v === undefined) return null;
    return Number.isInteger(v) && (v as number) >= lo && (v as number) <= hi ? null : `${k} must be a whole number from ${lo} to ${hi}`;
  };
  return int('durationMinutes', 5, 480) ?? int('bufferMinutes', 0, 240) ?? int('minNoticeHours', 0, 720) ?? int('maxDaysAhead', 1, 180);
}

const withUrl = (p: Row) => ({ ...p, url: bookingUrl(String(p['publicKey'])) });

crmSchedulerRouter.get('/pages', wrap('GET /crm-scheduler/pages', async (c) => {
  const { tenantId } = c.get('tenantCtx');
  const r = await sharedDb.execute(sql`SELECT * FROM "crmBookingPages" WHERE "tenantId" = ${tenantId} ORDER BY "createdAt" DESC`);
  return c.json(rowsOf(r).map(withUrl));
}));

crmSchedulerRouter.post('/pages', wrap('POST /crm-scheduler/pages', async (c) => {
  const { tenantId, identityId } = c.get('tenantCtx');
  const b = await body(c);
  const err = validatePage(b, true);
  if (err) return c.json({ error: err }, 400);
  const row = rowsOf(await sharedDb.execute(sql`
    INSERT INTO "crmBookingPages" ("tenantId", name, description, "ownerId", "durationMinutes", "bufferMinutes", "minNoticeHours", "maxDaysAhead", availability, location)
    VALUES (${tenantId}, ${String(b['name']).trim()}, ${(b['description'] as string) ?? null}, ${(b['ownerId'] as string) ?? identityId},
      ${(b['durationMinutes'] as number) ?? 30}, ${(b['bufferMinutes'] as number) ?? 10}, ${(b['minNoticeHours'] as number) ?? 4},
      ${(b['maxDaysAhead'] as number) ?? 30}, ${JSON.stringify(normalizeWindow(b['availability']))}::jsonb, ${(b['location'] as string) ?? null})
    RETURNING *
  `))[0]!;
  return c.json(withUrl(row), 201);
}));

crmSchedulerRouter.patch('/pages/:id', wrap('PATCH /crm-scheduler/pages/:id', async (c) => {
  const { tenantId } = c.get('tenantCtx');
  const b = await body(c);
  const err = validatePage(b, false);
  if (err) return c.json({ error: err }, 400);
  if (b['name'] !== undefined && !String(b['name']).trim()) return c.json({ error: 'name cannot be empty' }, 400);
  const row = rowsOf(await sharedDb.execute(sql`
    UPDATE "crmBookingPages" SET
      name = COALESCE(${(b['name'] as string) ?? null}, name),
      description = COALESCE(${(b['description'] as string) ?? null}, description),
      "ownerId" = COALESCE(${(b['ownerId'] as string) ?? null}, "ownerId"),
      "durationMinutes" = COALESCE(${(b['durationMinutes'] as number) ?? null}::int, "durationMinutes"),
      "bufferMinutes" = COALESCE(${(b['bufferMinutes'] as number) ?? null}::int, "bufferMinutes"),
      "minNoticeHours" = COALESCE(${(b['minNoticeHours'] as number) ?? null}::int, "minNoticeHours"),
      "maxDaysAhead" = COALESCE(${(b['maxDaysAhead'] as number) ?? null}::int, "maxDaysAhead"),
      availability = COALESCE(${b['availability'] !== undefined ? JSON.stringify(normalizeWindow(b['availability'])) : null}::jsonb, availability),
      location = COALESCE(${(b['location'] as string) ?? null}, location),
      active = COALESCE(${(b['active'] as boolean) ?? null}::boolean, active)
    WHERE id = ${c.req.param('id')!} AND "tenantId" = ${tenantId}
    RETURNING *
  `))[0];
  return row ? c.json(withUrl(row)) : c.json({ error: 'Not found' }, 404);
}));

crmSchedulerRouter.delete('/pages/:id', wrap('DELETE /crm-scheduler/pages/:id', async (c) => {
  const { tenantId } = c.get('tenantCtx');
  const r = await sharedDb.execute(sql`DELETE FROM "crmBookingPages" WHERE id = ${c.req.param('id')!} AND "tenantId" = ${tenantId} RETURNING id`);
  return rowsOf(r)[0] ? c.json({ ok: true }) : c.json({ error: 'Not found' }, 404);
}));

crmSchedulerRouter.get('/pages/:id/slots', wrap('GET /crm-scheduler/pages/:id/slots', async (c) => {
  const { tenantId } = c.get('tenantCtx');
  const p = rowsOf(await sharedDb.execute(sql`SELECT * FROM "crmBookingPages" WHERE id = ${c.req.param('id')!} AND "tenantId" = ${tenantId}`))[0];
  if (!p) return c.json({ error: 'Not found' }, 404);
  const busy = await busyFor(tenantId, String(p['ownerId']), Number(p['maxDaysAhead']));
  return c.json(computeSlots(rulesOf(p), busy).map((d) => d.toISOString()));
}));

// ── Calendars that block slots (each person manages their own) ──

const CALENDAR = sql`k.id, k.name, k.timezone, k."readAt", k."lastError", u.provider, u.email, jsonb_array_length(k.busy) AS periods`;
const myCalendars = (c: C, more = sql``) => sharedDb.execute(sql`
  SELECT ${CALENDAR} FROM "crmCalendars" k LEFT JOIN "userConnections" u ON u.id = k."connectionId"
  WHERE k."tenantId" = ${c.get('tenantCtx').tenantId} AND k."ownerId" = ${c.get('tenantCtx').identityId} ${more} ORDER BY k."createdAt"
`);

crmSchedulerRouter.get('/calendars', wrap('GET /crm-scheduler/calendars', async (c) => c.json(rowsOf(await myCalendars(c)))));

crmSchedulerRouter.post('/calendars', wrap('POST /crm-scheduler/calendars', async (c) => {
  const { tenantId, identityId } = c.get('tenantCtx');
  const b = await body(c);
  const address = feedAddress(String(b['url'] ?? ''));
  if (!address) return c.json({ error: 'Paste the private calendar address. It starts with https:// or webcal://' }, 400);
  const count = Number(rowsOf(await sharedDb.execute(sql`SELECT count(*)::int AS n FROM "crmCalendars" WHERE "tenantId" = ${tenantId} AND "ownerId" = ${identityId}`))[0]?.['n'] ?? 0);
  if (count >= 10) return c.json({ error: 'You can connect up to 10 calendars' }, 409);
  const timezone = normalizeWindow({ timezone: b['timezone'] }).timezone;
  const feedUrl = encryptSecret(address);
  let busy;
  try {
    busy = await readCalendar({ feedUrl, timezone });
  } catch (err) {
    return c.json({ error: err instanceof Error ? err.message : 'This calendar could not be read' }, 422);
  }
  const id = String(rowsOf(await sharedDb.execute(sql`
    INSERT INTO "crmCalendars" ("tenantId", "ownerId", name, "feedUrl", timezone, busy, "readAt", "triedAt")
    VALUES (${tenantId}, ${identityId}, ${String(b['name'] ?? '').trim().slice(0, 100) || new URL(address).hostname}, ${feedUrl}, ${timezone}, ${JSON.stringify(busy)}::jsonb, now(), now())
    RETURNING id
  `))[0]!['id']);
  return c.json(rowsOf(await myCalendars(c, sql`AND k.id = ${id}`))[0], 201);
}));

crmSchedulerRouter.post('/calendars/:id/refresh', wrap('POST /crm-scheduler/calendars/:id/refresh', async (c) => {
  const { tenantId, identityId } = c.get('tenantCtx');
  const k = rowsOf(await sharedDb.execute(sql`
    SELECT k.*, u.provider FROM "crmCalendars" k LEFT JOIN "userConnections" u ON u.id = k."connectionId"
    WHERE k.id = ${c.req.param('id')!} AND k."tenantId" = ${tenantId} AND k."ownerId" = ${identityId}
  `))[0];
  if (!k) return c.json({ error: 'Not found' }, 404);
  await refreshCalendar(k);
  const after = rowsOf(await myCalendars(c, sql`AND k.id = ${String(k['id'])}`))[0]!;
  return after['lastError'] ? c.json({ error: after['lastError'] }, 502) : c.json(after);
}));

crmSchedulerRouter.delete('/calendars/:id', wrap('DELETE /crm-scheduler/calendars/:id', async (c) => {
  const { tenantId, identityId } = c.get('tenantCtx');
  const row = rowsOf(await sharedDb.execute(sql`
    DELETE FROM "crmCalendars" WHERE id = ${c.req.param('id')!} AND "tenantId" = ${tenantId} AND "ownerId" = ${identityId} RETURNING "connectionId"
  `))[0];
  if (!row) return c.json({ error: 'Not found' }, 404);
  await dropIfUnused(row['connectionId'] as string | null);
  return c.json({ ok: true });
}));

// Upcoming meetings for the calendar view.
crmSchedulerRouter.get('/meetings', wrap('GET /crm-scheduler/meetings', async (c) => {
  const { tenantId } = c.get('tenantCtx');
  const ownerId = c.req.query('ownerId') ?? null;
  const days = Math.min(Number(c.req.query('days') ?? 14) || 14, 180);
  const r = await sharedDb.execute(sql`
    SELECT a.*, ct.name AS "contactName", ct.email AS "contactEmail" FROM "crmActivities" a
    LEFT JOIN "crmContacts" ct ON ct.id = a."contactId"
    WHERE a."tenantId" = ${tenantId} AND a.type = 'meeting' AND a."completedAt" IS NULL
      AND a."dueAt" BETWEEN now() - interval '1 hour' AND now() + make_interval(days => ${days}::int)
      AND (${ownerId}::text IS NULL OR a."ownerId" = ${ownerId})
    ORDER BY a."dueAt" LIMIT 500
  `);
  return c.json(rowsOf(r));
}));

// ── Public booking ────────────────────────────────────────────

const esc = (s: unknown) =>
  String(s ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]!);

async function loadPage(key: string) {
  if (!/^[a-f0-9]{16,64}$/.test(key)) return undefined;
  return rowsOf(await sharedDb.execute(sql`
    SELECT p.*, COALESCE(ts."companyName", t.name) AS "companyName", ts."smtpFromEmail" AS "organizerEmail"
    FROM "crmBookingPages" p
    LEFT JOIN "tenantSettings" ts ON ts."tenantId" = p."tenantId"
    LEFT JOIN tenants t ON t.id::text = p."tenantId"
    WHERE p."publicKey" = ${key} AND p.active
  `))[0];
}

function fmtSlot(d: Date, tz: string) {
  return {
    day: new Intl.DateTimeFormat('en-US', { timeZone: tz, weekday: 'long', month: 'long', day: 'numeric' }).format(d),
    time: new Intl.DateTimeFormat('en-US', { timeZone: tz, hour: 'numeric', minute: '2-digit' }).format(d),
  };
}

function renderBooking(p: Row, slots: Date[], notice?: string, values: Record<string, string> = {}) {
  const tz = normalizeWindow(p['availability']).timezone;
  const byDay = new Map<string, Date[]>();
  for (const s of slots) {
    const { day } = fmtSlot(s, tz);
    byDay.set(day, [...(byDay.get(day) ?? []), s]);
  }
  const days = [...byDay.entries()].slice(0, 14).map(([day, list]) => `<fieldset><legend>${esc(day)}</legend>${list
    .map((s) => `<label class="slot"><input type="radio" name="start" value="${s.toISOString()}" required${values['start'] === s.toISOString() ? ' checked' : ''}><span>${esc(fmtSlot(s, tz).time)}</span></label>`)
    .join('')}</fieldset>`).join('');
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(p['name'])}</title><style>body{font-family:system-ui,sans-serif;color:#111;max-width:720px;margin:0 auto;padding:24px 16px}
h1{font-size:22px;margin:0 0 4px}.muted{color:#666}fieldset{border:0;padding:0;margin:16px 0}legend{font-weight:600;margin-bottom:8px}
.slot{display:inline-block;margin:0 6px 6px 0}.slot input{position:absolute;opacity:0}.slot span{display:inline-block;padding:8px 12px;border:1px solid #c7d2fe;border-radius:6px;color:#3730a3;cursor:pointer}
.slot input:checked+span{background:#4f46e5;color:#fff;border-color:#4f46e5}.slot input:focus-visible+span{outline:2px solid #111}
.f{display:grid;gap:10px;max-width:420px;margin-top:16px}input[type=text],input[type=email],input[type=tel],textarea{font:inherit;padding:8px;border:1px solid #ccc;border-radius:6px}
button{font:inherit;padding:10px 14px;border:0;border-radius:6px;background:#4f46e5;color:#fff;cursor:pointer}.note{background:#fef2f2;color:#991b1b;padding:12px;border-radius:8px}</style></head><body>
<p class="muted">${esc(p['companyName'] ?? '')}</p><h1>${esc(p['name'])}</h1>
<p class="muted">${esc(p['durationMinutes'])} minutes${p['location'] ? ` · ${esc(p['location'])}` : ''} · Times shown in ${esc(tz)}</p>
${p['description'] ? `<p>${esc(p['description'])}</p>` : ''}${notice ? `<p class="note">${esc(notice)}</p>` : ''}
${slots.length ? `<form method="post">${days}<div class="f">
<label>Name<br><input type="text" name="name" required maxlength="200" autocomplete="name" value="${esc(values['name'])}"></label>
<label>Email<br><input type="email" name="email" required maxlength="200" autocomplete="email" value="${esc(values['email'])}"></label>
<label>Phone (optional)<br><input type="tel" name="phone" maxlength="50" autocomplete="tel" value="${esc(values['phone'])}"></label>
<label>Anything we should know? (optional)<br><textarea name="notes" rows="3" maxlength="2000">${esc(values['notes'])}</textarea></label>
<button type="submit">Book meeting</button></div></form>` : '<p>No times are available right now. Please check back later.</p>'}
</body></html>`;
}

publicBookingRouter.get('/:key', async (c) => {
  const p = await loadPage(c.req.param('key'));
  if (!p) return c.text('Booking page not found', 404);
  const slots = computeSlots(rulesOf(p), await busyFor(String(p['tenantId']), String(p['ownerId']), Number(p['maxDaysAhead'])));
  return c.html(renderBooking(p, slots));
});

publicBookingRouter.get('/:key/slots', async (c) => {
  const p = await loadPage(c.req.param('key'));
  if (!p) return c.json({ error: 'Booking page not found' }, 404);
  const slots = computeSlots(rulesOf(p), await busyFor(String(p['tenantId']), String(p['ownerId']), Number(p['maxDaysAhead'])));
  return c.json({ timezone: normalizeWindow(p['availability']).timezone, durationMinutes: Number(p['durationMinutes']), slots: slots.map((s) => s.toISOString()) });
});

type BookOk = { contactId: string; meetingId: string; start: Date; end: Date; when: string; icsUrl: string };

export async function book(
  p: Row,
  input: { start: string; name: string; email: string; phone?: string; notes?: string },
): Promise<BookOk | { error: string }> {
  const tenantId = String(p['tenantId']);
  const ownerId = String(p['ownerId']);
  const start = new Date(input.start);
  const dur = Number(p['durationMinutes']);
  const end = new Date(start.getTime() + dur * 60_000);
  const email = input.email.toLowerCase();
  // Asked before the transaction, so a slow calendar never holds the lock.
  const external = await calendarBusy(tenantId, ownerId, 10);

  const result = await sharedDb.transaction(async (tx): Promise<{ error: string } | { contactId: string; meetingId: string }> => {
    const t = tx as unknown as typeof sharedDb;
    // Serialise bookings per owner so two visitors cannot take the same slot.
    await t.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`booking:${tenantId}:${ownerId}`}))`);
    const busy = rowsOf(await t.execute(sql`
      SELECT "dueAt", COALESCE("durationMinutes", 30) AS minutes FROM "crmActivities"
      WHERE "tenantId" = ${tenantId} AND "ownerId" = ${ownerId} AND type = 'meeting' AND "completedAt" IS NULL
        AND "dueAt" BETWEEN ${new Date(start.getTime() - 86_400_000).toISOString()}::timestamptz AND ${new Date(end.getTime() + 86_400_000).toISOString()}::timestamptz
    `)).map((r) => {
      const s = new Date(r['dueAt'] as string);
      return { start: s, end: new Date(s.getTime() + Number(r['minutes']) * 60_000) };
    });
    if (!isBookable(rulesOf(p), [...busy, ...external], start)) return { error: 'That time is no longer available. Please pick another.' };

    let contact = rowsOf(await t.execute(sql`
      SELECT id FROM "crmContacts" WHERE "tenantId" = ${tenantId} AND lower(email) = ${email} ORDER BY "updatedAt" DESC LIMIT 1
    `))[0];
    if (!contact) {
      contact = rowsOf(await t.execute(sql`
        INSERT INTO "crmContacts" ("tenantId", name, email, phone, "ownerId", source, "lifecycleStage")
        VALUES (${tenantId}, ${input.name}, ${email}, ${input.phone || null}, ${ownerId}, 'booking', 'lead') RETURNING id
      `))[0]!;
    }
    const contactId = String(contact['id']);
    const meeting = rowsOf(await t.execute(sql`
      INSERT INTO "crmActivities" ("tenantId", type, subject, body, "contactId", "ownerId", "dueAt", "durationMinutes", metadata)
      VALUES (${tenantId}, 'meeting', ${`${String(p['name'])} with ${input.name}`}, ${input.notes || null}, ${contactId}, ${ownerId},
        ${start.toISOString()}::timestamptz, ${dur},
        ${JSON.stringify({ direction: 'inbound', bookingPageId: p['id'], endsAt: end.toISOString(), location: p['location'] ?? null, attendeeEmail: email, attendeeName: input.name })}::jsonb)
      RETURNING id
    `))[0]!;
    await t.execute(sql`UPDATE "crmBookingPages" SET bookings = bookings + 1 WHERE id = ${p['id'] as string}`);
    // A booked meeting ends meeting-sensitive sequences for this contact.
    await t.execute(sql`
      UPDATE "crmSequenceEnrollments" e SET status = 'stopped', "stoppedReason" = 'meeting_booked', "nextRunAt" = NULL, "finishedAt" = now(), "updatedAt" = now()
      FROM "crmSequences" s
      WHERE s.id = e."sequenceId" AND s."stopOnMeeting" AND e."tenantId" = ${tenantId} AND e."contactId" = ${contactId} AND e.status IN ('active', 'paused')
    `);
    return { contactId, meetingId: String(meeting['id']) };
  });
  if ('error' in result) return result;

  const tz = normalizeWindow(p['availability']).timezone;
  const when = `${fmtSlot(start, tz).day}, ${fmtSlot(start, tz).time} (${tz})`;
  const ics = `${publicBase()}/forms/book/ics/${result.meetingId}/${trackingSignature(`ics:${result.meetingId}`)}`;
  await sendEmail(tenantId, email, `Confirmed: ${String(p['name'])}`,
    `<p>Hi ${esc(input.name.split(/\s+/)[0])},</p><p>Your meeting <strong>${esc(p['name'])}</strong> is booked for <strong>${esc(when)}</strong>${p['location'] ? ` at ${esc(p['location'])}` : ''}.</p><p><a href="${esc(ics)}">Add to your calendar</a></p>`,
    'crm.booking_confirmed').catch(() => undefined);
  void addToCalendars(tenantId, ownerId, {
    id: result.meetingId, subject: `${String(p['name'])} with ${input.name}`, location: (p['location'] as string | null) ?? null, start, end,
    description: [`${input.name} <${email}>`, input.phone, input.notes].filter(Boolean).join('\n'),
  }).catch((err: unknown) => console.warn('[Scheduler] could not add the meeting to the calendar:', err instanceof Error ? err.message : err));
  try {
    await (sharedQueueService.enqueue as (n: string, payload: Row) => Promise<unknown>)('workflow.trigger', {
      tenantId, workflowName: 'meeting_booked', context: { ...result, bookingPageId: p['id'], start: start.toISOString() },
    });
  } catch {
    // best effort
  }
  return { ...result, start, end, when, icsUrl: ics };
}

publicBookingRouter.post('/:key', async (c) => {
  try {
    const p = await loadPage(c.req.param('key'));
    if (!p) return c.text('Booking page not found', 404);
    const json = (c.req.header('content-type') ?? '').includes('application/json');
    const raw: Record<string, unknown> = json ? await body(c) : await c.req.parseBody();
    const f = Object.fromEntries(Object.entries(raw).map(([k, v]) => [k, typeof v === 'string' ? v.trim().slice(0, k === 'notes' ? 2000 : 200) : '']));
    const fail = async (msg: string, status: 400 | 409) => {
      if (json) return c.json({ error: msg }, status);
      const slots = computeSlots(rulesOf(p), await busyFor(String(p['tenantId']), String(p['ownerId']), Number(p['maxDaysAhead'])));
      return c.html(renderBooking(p, slots, msg, f), status);
    };
    if (!f['name'] || !EMAIL_RE.test(f['email'] ?? '') || !f['start']) return fail('Please choose a time and enter your name and email.', 400);
    const r = await book(p, { start: f['start'] ?? '', name: f['name'] ?? '', email: f['email'] ?? '', phone: f['phone'], notes: f['notes'] });
    if ('error' in r) return fail(r.error, 409);
    if (json) return c.json({ ok: true, start: r.start.toISOString(), end: r.end.toISOString(), icsUrl: r.icsUrl }, 201);
    return c.html(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Booked</title></head>
<body style="font-family:system-ui,sans-serif;max-width:560px;margin:0 auto;padding:32px 16px"><h1 style="font-size:22px">You are booked</h1>
<p>${esc(p['name'])} on <strong>${esc(r.when)}</strong>.</p><p>A confirmation is on its way to ${esc(f['email'])}.</p>
<p><a href="${esc(r.icsUrl)}">Add to your calendar</a></p></body></html>`, 201);
  } catch (err) {
    return handleRouteError(c, err, 'POST /forms/book/:key');
  }
});

// Signed .ics download for the confirmation email.
publicBookingRouter.get('/ics/:meetingId/:sig', async (c) => {
  const id = c.req.param('meetingId');
  if (!verifyTracking(`ics:${id}`, '', c.req.param('sig'))) return c.text('Invalid link', 400);
  const m = rowsOf(await sharedDb.execute(sql`SELECT * FROM "crmActivities" WHERE id = ${id} AND type = 'meeting'`))[0];
  if (!m) return c.text('Meeting not found', 404);
  const meta = (m['metadata'] ?? {}) as Row;
  const start = new Date(m['dueAt'] as string);
  const ics = icsEvent({
    uid: `${id}@veska`, start, end: new Date(start.getTime() + Number(m['durationMinutes'] ?? 30) * 60_000),
    summary: String(m['subject']), description: (m['body'] as string) ?? undefined, location: (meta['location'] as string) ?? undefined,
  });
  return c.body(ics, 200, { 'Content-Type': 'text/calendar; charset=utf-8', 'Content-Disposition': 'attachment; filename="meeting.ics"' });
});

// ── Email open and click tracking (public) ────────────────────

export const trackingRouter = new Hono();

const PIXEL = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64');

async function recordEngagement(trackingId: string, kind: 'opens' | 'clicks', url?: string) {
  const firstKey = kind === 'opens' ? 'firstOpenedAt' : 'firstClickedAt';
  await sharedDb.execute(sql`
    UPDATE "crmActivities" SET metadata = metadata
      || jsonb_build_object(${kind}::text, COALESCE((metadata->>${kind})::int, 0) + 1)
      || jsonb_build_object(${firstKey}::text, COALESCE(metadata->>${firstKey}, to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')))
      || CASE WHEN ${url ?? null}::text IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('lastClickedUrl', ${url ?? null}::text) END
    WHERE metadata ? 'trackingId' AND metadata->>'trackingId' = ${trackingId}
  `);
  // For campaigns the tracking id is the recipient. A click also proves that the email was opened.
  await sharedDb.execute(sql`
    UPDATE "crmCampaignRecipients" SET "openedAt" = COALESCE("openedAt", now()), "clickedAt" = COALESCE("clickedAt", CASE WHEN ${kind} = 'clicks' THEN now() END) WHERE id = ${trackingId}
  `);
}

trackingRouter.get('/o/:tid/:sigGif', async (c) => {
  const tid = c.req.param('tid');
  const sig = c.req.param('sigGif').replace(/\.gif$/, '');
  if (verifyTracking(tid, '', sig)) await recordEngagement(tid, 'opens').catch(() => undefined);
  return c.body(PIXEL, 200, { 'Content-Type': 'image/gif', 'Cache-Control': 'no-store, max-age=0' });
});

trackingRouter.get('/c/:tid', async (c) => {
  const tid = c.req.param('tid');
  const url = c.req.query('u') ?? '';
  // Only redirect to URLs we signed, so this is never an open redirect.
  if (!/^https?:\/\//i.test(url) || !verifyTracking(tid, url, c.req.query('s') ?? '')) return c.text('Invalid link', 400);
  await recordEngagement(tid, 'clicks', url).catch(() => undefined);
  return c.redirect(url, 302);
});


