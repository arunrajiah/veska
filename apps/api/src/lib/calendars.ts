/** Busy times from people's own calendars, so that a booking page never offers a time that is taken. */
import ICAL from 'ical.js';
import { sql } from 'drizzle-orm';
import { sharedDb } from '../shared.js';
import { accessToken } from './connections.js';
import { safeFetch } from './safe-fetch.js';
import { wallClock, type Busy } from './scheduling.js';
import { decryptSecret } from './secrets.js';

type Row = Record<string, unknown>;
const rowsOf = (r: unknown): Row[] => ((r as { rows?: Row[] }).rows ?? (r as Row[])) ?? [];

/** Booking pages reach at most 180 days ahead. */
const DAYS_AHEAD = 182;
const MAX_FEED = 15_000_000;
const MAX_REPEATS = 20_000;

export class CalendarError extends Error {}

// ── iCalendar ─────────────────────────────────────────────────

const knownZone = (tz: string | null | undefined): string | null => {
  if (!tz) return null;
  try { return new Intl.DateTimeFormat('en-US', { timeZone: tz }).resolvedOptions().timeZone; } catch { return null; }
};

/** The instant at which clocks in a timezone show this time. */
export function fromWallClock(year: number, month: number, day: number, hour: number, minute: number, timeZone: string): number {
  const wanted = Date.UTC(year, month - 1, day, hour, minute);
  let t = wanted;
  for (let i = 0; i < 2; i++) {
    const w = wallClock(new Date(t), timeZone);
    t += wanted - (Date.parse(`${w.date}T00:00:00Z`) + w.minutes * 60_000);
  }
  return t;
}

/** Busy periods in an .ics file between two instants, with repeating events written out. */
export function busyInFeed(text: string, fallbackZone: string, from: Date, to: Date): Busy[] {
  let root: ICAL.Component;
  try {
    root = new ICAL.Component(ICAL.parse(text) as never);
  } catch {
    throw new CalendarError('This address does not return a calendar');
  }
  if (root.name !== 'vcalendar') throw new CalendarError('This address does not return a calendar');
  const own = knownZone(root.getFirstPropertyValue('x-wr-timezone') as string | null) ?? knownZone(fallbackZone) ?? 'UTC';
  // Feeds from Outlook name zones in their own way and describe them inside the file.
  const described = new Map(root.getAllSubcomponents('vtimezone').map((c) => [String(c.getFirstPropertyValue('tzid')), new ICAL.Timezone(c)]));

  const instant = (t: ICAL.Time, tzid: string | null): number => {
    if (t.zone === ICAL.Timezone.utcTimezone) return t.toUnixTime() * 1000;
    const named = t.isDate ? own : knownZone(tzid);
    if (!named && tzid && described.has(tzid)) {
      const zoned = t.clone();
      zoned.zone = described.get(tzid)!;
      return zoned.toUnixTime() * 1000;
    }
    return fromWallClock(t.year, t.month, t.day, t.isDate ? 0 : t.hour, t.isDate ? 0 : t.minute, named ?? own);
  };
  const tzidOf = (c: ICAL.Component, prop: string) => (c.getFirstProperty(prop)?.getParameter('tzid') as string | undefined) ?? null;

  const events = root.getAllSubcomponents('vevent');
  // A changed or cancelled occurrence is its own event that names the time it replaces.
  const replaced = new Map<string, Set<string>>();
  for (const c of events) {
    const at = c.getFirstPropertyValue('recurrence-id') as ICAL.Time | null;
    if (!at) continue;
    const uid = String(c.getFirstPropertyValue('uid'));
    replaced.set(uid, (replaced.get(uid) ?? new Set()).add(String(instant(at, tzidOf(c, 'recurrence-id')))));
  }

  const out: Busy[] = [];
  const min = from.getTime();
  const max = to.getTime();
  for (const c of events) {
    if (c.getFirstPropertyValue('status') === 'CANCELLED' || c.getFirstPropertyValue('transp') === 'TRANSPARENT') continue;
    if (String(c.getFirstPropertyValue('x-microsoft-cdo-busystatus') ?? '').toUpperCase() === 'FREE') continue;
    const start = c.getFirstPropertyValue('dtstart') as ICAL.Time | null;
    if (!start) continue;
    const tzid = tzidOf(c, 'dtstart');
    const first = instant(start, tzid);
    const end = c.getFirstPropertyValue('dtend') as ICAL.Time | null;
    const duration = c.getFirstPropertyValue('duration') as ICAL.Duration | null;
    const length = end ? instant(end, tzidOf(c, 'dtend')) - first : duration ? duration.toSeconds() * 1000 : start.isDate ? 86_400_000 : 0;
    if (length <= 0) continue;
    const add = (t: number) => { if (t < max && t + length > min) out.push({ start: new Date(t), end: new Date(t + length) }); };

    const recurring = !c.getFirstProperty('recurrence-id') && (c.getFirstProperty('rrule') || c.getFirstProperty('rdate'));
    if (!recurring) { add(first); continue; }
    const skip = replaced.get(String(c.getFirstPropertyValue('uid')));
    const removed = new Set(c.getAllProperties('exdate').flatMap((p) => p.getValues().map((v) => String(instant(v as ICAL.Time, (p.getParameter('tzid') as string | undefined) ?? null)))));
    try {
      const it = new ICAL.RecurExpansion({ component: c, dtstart: start });
      for (let i = 0; i < MAX_REPEATS; i++) {
        const next = it.next() as ICAL.Time | null | undefined;
        if (!next) break;
        const t = instant(next, tzid);
        if (t >= max) break;
        if (!skip?.has(String(t)) && !removed.has(String(t))) add(t);
      }
    } catch {
      add(first); // a repeat rule nobody can read still has its first date
    }
  }
  return out;
}

/** Overlapping and touching periods become one. Keeps what is stored small. */
export function mergeBusy(list: Busy[]): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  for (const [s, e] of list.map((b): [number, number] => [b.start.getTime(), b.end.getTime()]).sort((a, b) => a[0] - b[0])) {
    const last = out[out.length - 1];
    if (last && s <= last[1]) last[1] = Math.max(last[1], e);
    else out.push([s, e]);
  }
  return out;
}

/** People paste webcal:// links, which are plain https. */
export function feedAddress(raw: string): string | null {
  try {
    const url = new URL(raw.trim().replace(/^webcals?:\/\//i, 'https://'));
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.toString() : null;
  } catch {
    return null;
  }
}

async function readFeed(address: string, timezone: string, from: Date, to: Date): Promise<Busy[]> {
  let url = address;
  for (let hop = 0; hop < 4; hop++) {
    const res = await safeFetch(url, { headers: { Accept: 'text/calendar, */*;q=0.5' } });
    const next = res.status >= 300 && res.status < 400 ? res.headers.get('location') : null;
    if (next) { url = new URL(next, url).toString(); continue; } // checked again by safeFetch
    if (!res.ok) throw new CalendarError(res.status === 404 || res.status === 403 || res.status === 401 ? 'The calendar address is no longer valid' : `The calendar answered with status ${res.status}`);
    if (Number(res.headers.get('content-length') ?? 0) > MAX_FEED) throw new CalendarError('This calendar is too large');
    const text = await res.text();
    if (text.length > MAX_FEED) throw new CalendarError('This calendar is too large');
    return busyInFeed(text, timezone, from, to);
  }
  throw new CalendarError('The calendar address redirects too often');
}

// ── Google and Microsoft ──────────────────────────────────────

async function api(url: string, token: string, init: RequestInit = {}): Promise<Row> {
  const res = await fetch(url, {
    ...init, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', ...(init.headers as Record<string, string> | undefined) },
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new CalendarError(res.status === 401 || res.status === 403 ? 'The calendar no longer accepts this sign-in. Sign in again.' : `The calendar answered with status ${res.status}`);
  return (await res.json().catch(() => ({}))) as Row;
}

async function readGoogle(token: string, from: Date, to: Date): Promise<Busy[]> {
  const out: Busy[] = [];
  // One question may cover about three months.
  for (let t = from.getTime(); t < to.getTime(); t += 60 * 86_400_000) {
    const r = await api('https://www.googleapis.com/calendar/v3/freeBusy', token, {
      method: 'POST',
      body: JSON.stringify({ timeMin: new Date(t).toISOString(), timeMax: new Date(Math.min(t + 60 * 86_400_000, to.getTime())).toISOString(), items: [{ id: 'primary' }] }),
    });
    const calendars = (r['calendars'] ?? {}) as Record<string, { busy?: Array<{ start: string; end: string }>; errors?: unknown[] }>;
    const primary = calendars['primary'] ?? Object.values(calendars)[0];
    if (!primary || primary.errors?.length) throw new CalendarError('Google did not return this calendar');
    for (const b of primary.busy ?? []) out.push({ start: new Date(b.start), end: new Date(b.end) });
  }
  return out;
}

async function readMicrosoft(token: string, from: Date, to: Date): Promise<Busy[]> {
  const out: Busy[] = [];
  let url: string | undefined = `https://graph.microsoft.com/v1.0/me/calendarView?startDateTime=${from.toISOString()}&endDateTime=${to.toISOString()}&$select=start,end,showAs,isCancelled&$top=500`;
  for (let page = 0; url && page < 20; page++) {
    const r: Row = await api(url, token, { headers: { Prefer: 'outlook.timezone="UTC"' } });
    for (const e of (r['value'] ?? []) as Array<{ start: { dateTime: string }; end: { dateTime: string }; showAs?: string; isCancelled?: boolean }>) {
      if (e.isCancelled || ['free', 'workingElsewhere'].includes(e.showAs ?? '')) continue;
      out.push({ start: new Date(`${e.start.dateTime.slice(0, 19)}Z`), end: new Date(`${e.end.dateTime.slice(0, 19)}Z`) });
    }
    const next = r['@odata.nextLink'];
    url = typeof next === 'string' && next.startsWith('https://graph.microsoft.com/') ? next : undefined;
  }
  return out;
}

// ── Reading and caching ───────────────────────────────────────

const CALENDARS = sql`SELECT k.*, u.provider FROM "crmCalendars" k LEFT JOIN "userConnections" u ON u.id = k."connectionId"`;

/** Records name their owner by identity or by user account. Calendars are kept by identity. */
const ownedBy = (ownerId: string) => sql`(k."ownerId" = ${ownerId} OR k."ownerId" IN (SELECT us."identityId"::text FROM "users" us WHERE us.id::text = ${ownerId}))`;

export async function readCalendar(k: Row, now = new Date()): Promise<Array<[number, number]>> {
  const from = new Date(now.getTime() - 86_400_000);
  const to = new Date(now.getTime() + DAYS_AHEAD * 86_400_000);
  if (k['feedUrl']) return mergeBusy(await readFeed(decryptSecret(String(k['feedUrl'])), String(k['timezone']), from, to));
  const id = String(k['connectionId']);
  return mergeBusy(k['provider'] === 'google' ? await readGoogle(await accessToken(id, 'google'), from, to) : await readMicrosoft(await accessToken(id, 'graph'), from, to));
}

/** Reads a calendar again. A failure keeps the last known times and is shown on the Scheduler page. */
export async function refreshCalendar(k: Row): Promise<Array<[number, number]>> {
  const id = String(k['id']);
  try {
    const busy = await readCalendar(k);
    await sharedDb.execute(sql`UPDATE "crmCalendars" SET busy = ${JSON.stringify(busy)}::jsonb, "readAt" = now(), "triedAt" = now(), "lastError" = NULL WHERE id = ${id}`);
    return busy;
  } catch (err) {
    const why = (err instanceof Error ? err.message : String(err)).slice(0, 300);
    await sharedDb.execute(sql`UPDATE "crmCalendars" SET "lastError" = ${why}, "triedAt" = now() WHERE id = ${id}`);
    return (k['busy'] as Array<[number, number]>) ?? [];
  }
}

/**
 * Busy times of one person across their calendars. Whoever finds a stale calendar reads it again;
 * others get the last known times meanwhile, so a busy booking page does not flood the calendar.
 */
export async function calendarBusy(tenantId: string, ownerId: string, maxAgeSeconds: number): Promise<Busy[]> {
  const all = rowsOf(await sharedDb.execute(sql`${CALENDARS} WHERE k."tenantId" = ${tenantId} AND ${ownedBy(ownerId)}`));
  if (!all.length) return [];
  const lists = await Promise.all(all.map(async (k) => {
    // Feeds are made for reading every few minutes, not on every visit.
    const age = k['feedUrl'] ? Math.max(maxAgeSeconds, 120) : maxAgeSeconds;
    const [claimed] = rowsOf(await sharedDb.execute(sql`
      UPDATE "crmCalendars" SET "triedAt" = now() WHERE id = ${String(k['id'])} AND ("triedAt" IS NULL OR "triedAt" < now() - make_interval(secs => ${age})) RETURNING id
    `));
    return claimed ? refreshCalendar(k) : ((k['busy'] as Array<[number, number]>) ?? []);
  }));
  return lists.flat().map(([s, e]) => ({ start: new Date(s), end: new Date(e) }));
}

/** Puts a booked meeting in the owner's Google or Microsoft calendar. */
export async function addToCalendars(tenantId: string, ownerId: string, m: { id: string; subject: string; description: string; location?: string | null; start: Date; end: Date }): Promise<void> {
  const connected = rowsOf(await sharedDb.execute(sql`${CALENDARS} WHERE k."tenantId" = ${tenantId} AND ${ownedBy(ownerId)} AND k."connectionId" IS NOT NULL ORDER BY k."createdAt" LIMIT 1`))[0];
  if (!connected) return;
  const id = String(connected['connectionId']);
  if (connected['provider'] === 'google') {
    await api('https://www.googleapis.com/calendar/v3/calendars/primary/events', await accessToken(id, 'google'), {
      method: 'POST',
      body: JSON.stringify({
        summary: m.subject, description: m.description, ...(m.location ? { location: m.location } : {}),
        start: { dateTime: m.start.toISOString() }, end: { dateTime: m.end.toISOString() },
      }),
    });
  } else {
    const at = (d: Date) => ({ dateTime: d.toISOString().slice(0, 19), timeZone: 'UTC' });
    await api('https://graph.microsoft.com/v1.0/me/events', await accessToken(id, 'graph'), {
      method: 'POST',
      body: JSON.stringify({
        subject: m.subject, body: { contentType: 'text', content: m.description }, start: at(m.start), end: at(m.end), transactionId: m.id,
        ...(m.location ? { location: { displayName: m.location } } : {}),
      }),
    });
  }
}
