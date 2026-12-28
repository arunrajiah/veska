import { afterEach, describe, expect, it, vi } from 'vitest';
vi.mock('../../shared.js', () => ({ sharedDb: {} }));

import { busyInFeed, feedAddress, fromWallClock, mergeBusy } from '../calendars.js';
import { emailIn, readConnectState, signConnectState, signInAddress } from '../connections.js';

const ics = (...events: string[]) => ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:x', ...events, 'END:VCALENDAR'].join('\r\n');
const event = (...lines: string[]) => ['BEGIN:VEVENT', 'UID:u1', 'DTSTAMP:20260101T000000Z', ...lines, 'END:VEVENT'].join('\r\n');
const read = (text: string, from = '2026-03-01', to = '2026-04-15', zone = 'UTC') =>
  busyInFeed(text, zone, new Date(from), new Date(to)).map((b) => `${b.start.toISOString().slice(0, 16)}/${b.end.toISOString().slice(0, 16)}`);

afterEach(() => vi.unstubAllEnvs());

describe('calendar feeds', () => {
  it('reads UTC, zoned and floating times', () => {
    expect(read(ics(event('DTSTART:20260310T090000Z', 'DTEND:20260310T100000Z')))).toEqual(['2026-03-10T09:00/2026-03-10T10:00']);
    expect(read(ics(event('DTSTART;TZID=Asia/Kolkata:20260310T090000', 'DURATION:PT30M')))).toEqual(['2026-03-10T03:30/2026-03-10T04:00']);
    expect(read(ics(event('DTSTART:20260310T090000', 'DTEND:20260310T100000')), undefined, undefined, 'America/New_York')).toEqual(['2026-03-10T13:00/2026-03-10T14:00']);
  });
  it('blocks a whole day in the timezone of its owner', () => {
    expect(read(ics(event('DTSTART;VALUE=DATE:20260310', 'DTEND;VALUE=DATE:20260311')), undefined, undefined, 'Asia/Kolkata')).toEqual(['2026-03-09T18:30/2026-03-10T18:30']);
  });
  it('keeps the local hour of a repeating meeting when clocks change', () => {
    const weekly = event('DTSTART;TZID=America/New_York:20260302T090000', 'DTEND;TZID=America/New_York:20260302T100000', 'RRULE:FREQ=WEEKLY;COUNT=3');
    expect(read(ics(weekly))).toEqual(['2026-03-02T14:00/2026-03-02T15:00', '2026-03-09T13:00/2026-03-09T14:00', '2026-03-16T13:00/2026-03-16T14:00']);
  });
  it('follows removed, moved and cancelled occurrences', () => {
    const daily = event('DTSTART:20260310T090000Z', 'DTEND:20260310T093000Z', 'RRULE:FREQ=DAILY;COUNT=4', 'EXDATE:20260311T090000Z');
    const moved = event('RECURRENCE-ID:20260312T090000Z', 'DTSTART:20260312T150000Z', 'DTEND:20260312T153000Z');
    const cancelled = event('RECURRENCE-ID:20260313T090000Z', 'DTSTART:20260313T090000Z', 'DTEND:20260313T093000Z', 'STATUS:CANCELLED');
    expect(read(ics(daily, moved, cancelled))).toEqual(['2026-03-10T09:00/2026-03-10T09:30', '2026-03-12T15:00/2026-03-12T15:30']);
  });
  it('finds occurrences of a meeting that began years ago', () => {
    expect(read(ics(event('DTSTART:20200101T090000Z', 'DTEND:20200101T100000Z', 'RRULE:FREQ=DAILY')), '2026-03-01', '2026-03-03')).toHaveLength(2);
  });
  it('leaves out free and cancelled events', () => {
    const at = ['DTSTART:20260310T090000Z', 'DTEND:20260310T100000Z'];
    expect(read(ics(event(...at, 'TRANSP:TRANSPARENT'), event(...at, 'STATUS:CANCELLED'), event(...at, 'X-MICROSOFT-CDO-BUSYSTATUS:FREE')))).toEqual([]);
  });
  it('uses a timezone that the file describes itself', () => {
    const zone = ['BEGIN:VTIMEZONE', 'TZID:Our Office', 'BEGIN:STANDARD', 'DTSTART:16010101T000000', 'TZOFFSETFROM:+0530', 'TZOFFSETTO:+0530', 'END:STANDARD', 'END:VTIMEZONE'].join('\r\n');
    expect(read(ics(zone, event('DTSTART;TZID=Our Office:20260310T090000', 'DTEND;TZID=Our Office:20260310T100000')))).toEqual(['2026-03-10T03:30/2026-03-10T04:30']);
  });
  it('explains a page that is not a calendar', () => expect(() => read('<html></html>')).toThrow(/calendar/));
  it('joins overlapping times', () => {
    const b = (s: number, e: number) => ({ start: new Date(s), end: new Date(e) });
    expect(mergeBusy([b(5, 9), b(1, 3), b(2, 5), b(20, 21)])).toEqual([[1, 9], [20, 21]]);
  });
  it('accepts web and calendar links only', () => {
    expect(feedAddress('webcal://x.test/a.ics')).toBe('https://x.test/a.ics');
    expect(feedAddress('file:///etc/passwd')).toBeNull();
    expect(feedAddress('nonsense')).toBeNull();
  });
  it('turns wall clock time into an instant', () => expect(new Date(fromWallClock(2026, 7, 1, 9, 0, 'Europe/London')).toISOString()).toBe('2026-07-01T08:00:00.000Z'));
});

describe('signing in', () => {
  const state = { tenantId: 't', userId: 'u', provider: 'google' as const, wants: { mail: true, calendar: false }, expires: Date.now() + 60_000 };
  it('accepts its own state only, for a short time', () => {
    vi.stubEnv('MAGIC_LINK_SECRET', 'secret');
    const raw = signConnectState(state);
    expect(readConnectState(raw)).toEqual(state);
    expect(readConnectState(`${raw}x`)).toBeNull();
    expect(readConnectState(raw.replace('account.', ''))).toBeNull();
    expect(readConnectState(raw, Date.now() + 120_000)).toBeNull();
  });
  it('asks only for what is needed', () => {
    vi.stubEnv('MAGIC_LINK_SECRET', 'secret');
    vi.stubEnv('GOOGLE_CLIENT_ID', 'id');
    vi.stubEnv('GOOGLE_CLIENT_SECRET', 's');
    const url = new URL(signInAddress('t', 'u', 'google', { mail: false, calendar: true }));
    expect(url.searchParams.get('scope')).toContain('calendar.freebusy');
    expect(url.searchParams.get('scope')).not.toContain('mail.google.com');
    expect(() => signInAddress('t', 'u', 'microsoft', { mail: true, calendar: false })).toThrow(/not set up/);
  });
  it('reads the address from the ID token', () => {
    const token = (c: object) => `x.${Buffer.from(JSON.stringify(c)).toString('base64url')}.y`;
    expect(emailIn(token({ preferred_username: 'Dana@Acme.test' }))).toBe('dana@acme.test');
    expect(emailIn(token({ name: 'x' }))).toBeNull();
    expect(emailIn('junk')).toBeNull();
  });
});
