import { describe, it, expect } from 'vitest';
import { computeQuote, validateQuoteItems, cents } from '../quotes.js';
import { computeSlots, isBookable, icsEvent } from '../scheduling.js';
import { emailHtml, verifyTracking, trackingSignature } from '../sequences.js';

describe('computeQuote', () => {
  it('applies line discounts, a quote discount before tax, and per-line tax', () => {
    const q = computeQuote([
      { description: 'Licence', quantity: 10, unitPrice: 100, discountPct: 10, taxRate: 0.2, recurring: 'yearly' }, // 900
      { description: 'Onboarding', quantity: 1, unitPrice: 500 }, // 500, no tax
    ], 10);
    expect(q.lines.map((l) => l.lineTotal)).toEqual([900, 500]);
    expect(q.subtotal).toBe(1400);
    expect(q.discountTotal).toBe(140);
    expect(q.taxTotal).toBe(162); // 900 * 0.9 * 0.2
    expect(q.total).toBe(1422);
    expect(q.recurringTotals).toEqual({ yearly: 810 });
  });

  it('rounds to cents so totals add up', () => {
    const q = computeQuote([{ description: 'x', quantity: 3, unitPrice: 0.333, taxRate: 0.0725 }]);
    expect(q.subtotal).toBe(1);
    expect(q.total).toBe(cents(q.subtotal - q.discountTotal + q.taxTotal));
  });

  it('validates items', () => {
    expect(validateQuoteItems([])).toMatch(/at least one/);
    expect(validateQuoteItems([{ description: '', quantity: 1 }])).toMatch(/description/);
    expect(validateQuoteItems([{ description: 'a', quantity: 0 }])).toMatch(/quantity/);
    expect(validateQuoteItems([{ description: 'a', taxRate: 20 }])).toMatch(/0.2 = 20%/);
    expect(validateQuoteItems([{ description: 'a', recurring: 'weekly' }])).toMatch(/recurring/);
    expect(validateQuoteItems([{ description: 'a', quantity: 2, unitPrice: 5 }])).toBeNull();
  });
});

describe('computeSlots', () => {
  const rules = {
    availability: { days: [1, 2, 3, 4, 5], startHour: 9, endHour: 12, timezone: 'Asia/Kolkata' },
    durationMinutes: 30, bufferMinutes: 0, minNoticeHours: 0, maxDaysAhead: 1,
  };
  const monMorningIst = new Date('2026-11-16T03:00:00Z'); // Mon 08:30 IST

  it('offers slots on the half hour in the page timezone, ending inside the window', () => {
    const slots = computeSlots(rules, [], monMorningIst).filter((s) => s < new Date('2026-11-16T12:00:00Z'));
    expect(slots[0]!.toISOString()).toBe('2026-11-16T03:30:00.000Z'); // 09:00 IST
    expect(slots.at(-1)!.toISOString()).toBe('2026-11-16T06:00:00.000Z'); // 11:30 IST, ends 12:00
    expect(slots).toHaveLength(6);
  });

  it('removes busy times plus buffer and honours minimum notice', () => {
    const busy = [{ start: new Date('2026-11-16T04:30:00Z'), end: new Date('2026-11-16T05:00:00Z') }]; // 10:00-10:30 IST
    const slots = computeSlots({ ...rules, bufferMinutes: 15, minNoticeHours: 1 }, busy, monMorningIst)
      .filter((s) => s < new Date('2026-11-16T12:00:00Z')).map((s) => s.toISOString());
    // notice pushes past 09:30; 09:30 and 10:30 are blocked by the buffer
    expect(slots).toEqual(['2026-11-16T05:30:00.000Z', '2026-11-16T06:00:00.000Z']);
  });

  it('skips weekends and rejects off-grid or past times at booking', () => {
    const sat = new Date('2026-11-21T03:00:00Z');
    expect(computeSlots(rules, [], sat).every((s) => s >= new Date('2026-11-23T00:00:00Z'))).toBe(true);
    expect(isBookable(rules, [], new Date('2026-11-16T03:30:00Z'), monMorningIst)).toBe(true);
    expect(isBookable(rules, [], new Date('2026-11-16T03:45:00Z'), monMorningIst)).toBe(false);
    expect(isBookable(rules, [], new Date('2026-11-16T02:30:00Z'), monMorningIst)).toBe(false);
    expect(isBookable(rules, [], new Date('not a date'), monMorningIst)).toBe(false);
  });

  it('builds a valid iCalendar event', () => {
    const ics = icsEvent({ uid: 'm1@veska', start: new Date('2026-11-16T03:30:00Z'), end: new Date('2026-11-16T04:00:00Z'), summary: 'Demo, intro; call' });
    expect(ics).toContain('DTSTART:20261116T033000Z');
    expect(ics).toContain('SUMMARY:Demo\\, intro\\; call');
    expect(ics.split('\r\n')[0]).toBe('BEGIN:VCALENDAR');
  });
});

describe('email tracking', () => {
  it('wraps links in signed click redirects and adds an open pixel', () => {
    const html = emailHtml('See https://example.com/pricing?a=1&b=2.\nThanks', 'c1', 't1');
    const href = html.match(/href="([^"]+track\/c[^"]+)"/)![1]!.replace(/&amp;/g, '&');
    const u = new URL(href);
    expect(u.searchParams.get('u')).toBe('https://example.com/pricing?a=1&b=2');
    expect(verifyTracking('t1', u.searchParams.get('u')!, u.searchParams.get('s')!)).toBe(true);
    expect(verifyTracking('t1', 'https://evil.example', u.searchParams.get('s')!)).toBe(false);
    expect(html).toContain(`/track/o/t1/${trackingSignature('t1')}.gif`);
    expect(html).toContain('>https://example.com/pricing?a=1&amp;b=2</a>.');
  });

  it('leaves links untracked without a tracking id', () => {
    expect(emailHtml('Go to https://x.io now', 'c1')).toContain('<a href="https://x.io">https://x.io</a> now');
  });
});
