// Meeting slot computation for public booking pages. Pure: availability is
// the page's working hours in its timezone minus existing meetings (with a
// buffer on both sides), minimum notice and a booking horizon.

import { normalizeWindow, type SendWindow } from './sequences.js';

export interface BookingRules {
  availability: unknown; // SendWindow shape
  durationMinutes: number;
  bufferMinutes: number;
  minNoticeHours: number;
  maxDaysAhead: number;
}

export interface Busy {
  start: Date;
  end: Date;
}

const fmtCache = new Map<string, Intl.DateTimeFormat>();
const WD: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

/** Wall-clock parts of an instant in a timezone. */
export function wallClock(d: Date, timeZone: string) {
  let f = fmtCache.get(timeZone);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone, weekday: 'short', year: 'numeric', month: '2-digit', day: '2-digit', hour: 'numeric', minute: '2-digit', hourCycle: 'h23',
    });
    fmtCache.set(timeZone, f);
  }
  const p = Object.fromEntries(f.formatToParts(d).map((x) => [x.type, x.value]));
  return {
    weekday: WD[p['weekday'] ?? 'Sun'] ?? 0,
    date: `${p['year']}-${p['month']}-${p['day']}`,
    minutes: (Number(p['hour']) % 24) * 60 + Number(p['minute']),
  };
}

const STEP = 15 * 60_000;

function prepare(rules: BookingRules, busy: Busy[], now: Date) {
  const dur = Math.max(5, rules.durationMinutes);
  const buffer = Math.max(0, rules.bufferMinutes) * 60_000;
  return {
    w: normalizeWindow(rules.availability) as SendWindow,
    dur,
    step: Math.ceil(dur / 15) * 15,
    earliest: now.getTime() + Math.max(0, rules.minNoticeHours) * 3_600_000,
    latest: now.getTime() + Math.max(1, rules.maxDaysAhead) * 86_400_000,
    blocked: busy.map((b) => ({ s: b.start.getTime() - buffer, e: b.end.getTime() + buffer })),
  };
}

function slotOk(p: ReturnType<typeof prepare>, t: number): boolean {
  if (t % STEP !== 0 || t < p.earliest || t > p.latest) return false;
  const start = wallClock(new Date(t), p.w.timezone);
  if (!p.w.days.includes(start.weekday)) return false;
  const fromOpen = start.minutes - p.w.startHour * 60;
  if (fromOpen < 0 || fromOpen % p.step !== 0) return false;
  const endT = t + p.dur * 60_000;
  const end = wallClock(new Date(endT - 60_000), p.w.timezone); // last minute of the meeting
  if (end.date !== start.date || end.minutes >= p.w.endHour * 60) return false;
  return !p.blocked.some((b) => t < b.e && endT > b.s);
}

/**
 * Bookable start times. Slots start at the window opening and repeat every
 * `durationMinutes` (rounded up to 15), so a 30 minute page offers 9:00,
 * 9:30, ... in the page's own timezone, whatever the visitor's timezone is.
 */
export function computeSlots(rules: BookingRules, busy: Busy[], now: Date = new Date(), limit = 300): Date[] {
  const p = prepare(rules, busy, now);
  const out: Date[] = [];
  for (let t = Math.ceil(p.earliest / STEP) * STEP; t <= p.latest && out.length < limit; t += STEP) {
    if (slotOk(p, t)) out.push(new Date(t));
  }
  return out;
}

/** True when `start` is a bookable slot (re-checked at booking time against fresh busy times). */
export function isBookable(rules: BookingRules, busy: Busy[], start: Date, now: Date = new Date()): boolean {
  if (Number.isNaN(start.getTime())) return false;
  return slotOk(prepare(rules, busy, now), start.getTime());
}

/** Minimal iCalendar invite so the attendee can add the meeting to any calendar. */
export function icsEvent(opts: { uid: string; start: Date; end: Date; summary: string; description?: string; location?: string; organizerEmail?: string }) {
  const fmt = (d: Date) => d.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
  const esc = (s: string) => s.replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/[,;]/g, (m) => `\\${m}`);
  return [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Veska//CRM//EN', 'METHOD:REQUEST', 'BEGIN:VEVENT',
    `UID:${opts.uid}`, `DTSTAMP:${fmt(new Date())}`, `DTSTART:${fmt(opts.start)}`, `DTEND:${fmt(opts.end)}`,
    `SUMMARY:${esc(opts.summary)}`,
    ...(opts.description ? [`DESCRIPTION:${esc(opts.description)}`] : []),
    ...(opts.location ? [`LOCATION:${esc(opts.location)}`] : []),
    ...(opts.organizerEmail ? [`ORGANIZER:mailto:${opts.organizerEmail}`] : []),
    'END:VEVENT', 'END:VCALENDAR',
  ].join('\r\n');
}
