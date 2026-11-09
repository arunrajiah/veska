import { describe, it, expect } from 'vitest';
import {
  renderTemplate,
  contactVars,
  scheduleNext,
  normalizeWindow,
  inWindow,
  validateSteps,
  unsubscribeSignature,
  verifyUnsubscribe,
  emailHtml,
  phoneKey,
} from '../sequences.js';

describe('renderTemplate', () => {
  const vars = contactVars({ name: 'Ada Lovelace', company: 'Engine Co', title: '' });
  it('fills placeholders and fallbacks', () => {
    expect(renderTemplate('Hi {{first_name}}, how is {{ company }}?', vars)).toBe('Hi Ada, how is Engine Co?');
    expect(renderTemplate('Hi {{title | there}}', vars)).toBe('Hi there');
    expect(renderTemplate('Hi {{missing}}, thanks', vars)).toBe('Hi, thanks');
    expect(renderTemplate(null, vars)).toBe('');
  });
});

describe('send window', () => {
  const w = normalizeWindow({ days: [1, 2, 3, 4, 5], startHour: 9, endHour: 17, timezone: 'Asia/Kolkata' });

  it('normalises bad input to safe defaults', () => {
    expect(normalizeWindow({ days: [9], startHour: 30, endHour: 2, timezone: 'Mars/Base' })).toEqual({
      days: [1, 2, 3, 4, 5], startHour: 23, endHour: 24, timezone: 'UTC',
    });
  });

  it('keeps a time already inside the window', () => {
    // Mon 2026-11-09 10:00 IST = 04:30 UTC
    const t = new Date('2026-11-09T04:30:00Z');
    expect(scheduleNext(t, 0, w).toISOString()).toBe(t.toISOString());
  });

  it('moves a Friday-evening send to Monday morning in the window timezone', () => {
    // Fri 2026-11-13 18:30 IST = 13:00 UTC; next slot Mon 09:00-ish IST
    const next = scheduleNext(new Date('2026-11-13T13:00:00Z'), 0, w);
    expect(inWindow(next, w)).toBe(true);
    expect(next.toISOString()).toBe('2026-11-16T03:30:00.000Z'); // 09:00 IST (UTC+5:30)
  });

  it('applies the delay before fitting the window', () => {
    const next = scheduleNext(new Date('2026-11-09T04:30:00Z'), 2, w); // Wed 10:00 IST
    expect(next.toISOString()).toBe('2026-11-11T04:30:00.000Z');
  });

  it('respects DST in America/New_York', () => {
    const ny = normalizeWindow({ days: [0, 1, 2, 3, 4, 5, 6], startHour: 9, endHour: 10, timezone: 'America/New_York' });
    // Sun 2026-11-01 is the DST end. 06:00 UTC = 01:00 EST; next 09:00 EST = 14:00 UTC
    expect(scheduleNext(new Date('2026-11-01T06:00:00Z'), 0, ny).toISOString()).toBe('2026-11-01T14:00:00.000Z');
  });
});

describe('validateSteps', () => {
  it('accepts a typical multi-channel cadence', () => {
    expect(validateSteps([
      { type: 'email', delayDays: 0, subject: 'Hi {{first_name}}', body: 'Quick question about {{company}}' },
      { type: 'whatsapp', delayDays: 2, body: 'Following up {{first_name | there}}' },
      { type: 'call', delayDays: 3, subject: 'Call {{name}}' },
    ])).toBeNull();
  });

  it('rejects empty, malformed and unknown-placeholder steps', () => {
    expect(validateSteps([])).toMatch(/at least one/);
    expect(validateSteps([{ type: 'fax' }])).toMatch(/type must be/);
    expect(validateSteps([{ type: 'email', subject: 'x' }])).toMatch(/subject and body/);
    expect(validateSteps([{ type: 'sms', body: 'x', delayDays: -1 }])).toMatch(/delayDays/);
    expect(validateSteps([{ type: 'email', subject: 'Hi {{frist_name}}', body: 'b' }])).toMatch(/frist_name/);
  });
});

describe('unsubscribe', () => {
  it('signs and verifies per contact', () => {
    const sig = unsubscribeSignature('c1');
    expect(verifyUnsubscribe('c1', sig)).toBe(true);
    expect(verifyUnsubscribe('c2', sig)).toBe(false);
    expect(verifyUnsubscribe('c1', 'short')).toBe(false);
  });

  it('escapes the body and appends the unsubscribe link', () => {
    const html = emailHtml('Hello <b>you</b>\n\nBye', 'c1');
    expect(html).toContain('<p>Hello &lt;b&gt;you&lt;/b&gt;</p><p>Bye</p>');
    expect(html).toContain(`/forms/u/c1/${unsubscribeSignature('c1')}`);
  });
});

describe('phoneKey', () => {
  it('matches WhatsApp sender ids to stored phone numbers', () => {
    expect(phoneKey('whatsapp:+1 (555) 123-4567')).toBe(phoneKey('555-123-4567'));
    expect(phoneKey('123')).toBe('');
  });
});
