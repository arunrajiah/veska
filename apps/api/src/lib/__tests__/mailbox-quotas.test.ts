import { afterEach, describe, it, expect, vi } from 'vitest';

vi.mock('../../shared.js', () => ({ sharedDb: { execute: vi.fn(async () => []) }, sharedLlm: {}, sharedQueueService: {} }));

import { isAutoReply, mailError, parseHeaders, stripQuoted } from '../mailbox.js';
import { computeAttainment, converter, monthsOf, type QuotaDeal } from '../quotas.js';
import { buildForecast, forecastCategory } from '../crm-intelligence.js';
import { decryptSecret, encryptSecret } from '../secrets.js';
import { quotePdf } from '../quote-pdf.js';
import { emailHtml } from '../sequences.js';

afterEach(() => vi.unstubAllEnvs());

describe('mail parsing', () => {
  it('unfolds headers and spots automatic replies', () => {
    const h = parseHeaders('Subject: hi\r\nReferences: <a@x>\r\n <b@x>\r\nAuto-Submitted: auto-replied\r\n');
    expect(h['references']).toBe('<a@x> <b@x>');
    expect(isAutoReply(h)).toBe(true);
    expect(isAutoReply(parseHeaders('Auto-Submitted: no\r\n'))).toBe(false);
  });

  it('keeps only the new part of a reply', () => {
    expect(stripQuoted('Sounds good.\n\nOn Mon, 1 Dec 2026 at 10:00, Sam <s@x.io> wrote:\n> old\n> text')).toBe('Sounds good.');
    expect(stripQuoted('Yes\r\n\r\nFrom: Sam\r\nSent: Monday\r\nold')).toBe('Yes');
    expect(stripQuoted('> only\n> quoted')).toBe('> only\n> quoted');
    expect(stripQuoted('a\0b')).toBe('ab');
  });

  it('explains login failures', () => {
    expect(mailError({ authenticationFailed: true })).toMatch(/app password/);
    expect(mailError({ authenticationFailed: true }, true)).toMatch(/Sign in again/);
    expect(mailError({ code: 'ENOTFOUND' })).toMatch(/not found/);
  });

  it('leaves the unsubscribe footer off personal email', () => {
    expect(emailHtml('Hi', 'c1', 't1', { unsubscribe: false })).not.toContain('Unsubscribe');
    expect(emailHtml('Hi', 'c1', 't1')).toContain('Unsubscribe');
  });
});

describe('stored passwords', () => {
  it('round-trips with a full key, a short key and the fallback secret', () => {
    for (const env of [{ SETTINGS_ENCRYPTION_KEY: 'k'.repeat(40) }, { SETTINGS_ENCRYPTION_KEY: 'short' }, { SETTINGS_ENCRYPTION_KEY: '', MAGIC_LINK_SECRET: 'm'.repeat(32) }]) {
      for (const [k, v] of Object.entries(env)) vi.stubEnv(k, v);
      const e = encryptSecret('pässword');
      expect(e).not.toContain('pässword');
      expect(decryptSecret(e)).toBe('pässword');
    }
  });

  it('refuses to store a password without any secret', () => {
    vi.stubEnv('SETTINGS_ENCRYPTION_KEY', '');
    vi.stubEnv('MAGIC_LINK_SECRET', '');
    expect(() => encryptSecret('x')).toThrow(/SETTINGS_ENCRYPTION_KEY/);
  });
});

describe('forecast categories and quotas', () => {
  const deals: QuotaDeal[] = [
    { id: '1', ownerId: 'a', value: 1000, currency: 'USD', status: 'won', closedAt: '2026-12-05' },
    { id: '2', ownerId: 'a', value: 500, currency: 'USD', status: 'open', probability: 10, forecastCategory: 'commit', expectedCloseDate: '2026-12-20' },
    { id: '3', ownerId: 'b', value: 900, currency: 'EUR', status: 'open', probability: 90, expectedCloseDate: '2026-11-20' },
    { id: '4', ownerId: 'b', value: 700, currency: 'JPY', status: 'open', probability: 90, expectedCloseDate: '2026-12-20' },
    { id: '5', ownerId: 'a', value: 9999, currency: 'USD', status: 'open', forecastCategory: 'omitted', probability: 90, expectedCloseDate: '2026-12-21' },
  ];

  it('prefers the rep call over probability and leaves omitted deals out', () => {
    expect(forecastCategory({ probability: 75 })).toBe('commit');
    expect(forecastCategory({ probability: 75, forecastCategory: 'pipeline' })).toBe('pipeline');
    const f = buildForecast(deals.filter((d) => d.ownerId === 'a'));
    expect(f.totals).toMatchObject({ pipeline: 500, commit: 500, bestCase: 500, won: 1000 });
  });

  it('adds monthly quotas into a quarter, converts currency and reports what it could not convert', () => {
    expect(monthsOf('2026-Q4')).toEqual(['2026-10', '2026-11', '2026-12']);
    const convert = converter([{ base: 'USD', target: 'EUR', rate: 0.9 }, { base: 'USD', target: 'EUR', rate: 0.5 }]);
    const rows = computeAttainment('2026-Q4', [
      { ownerId: 'a', period: '2026-11', target: 1000, currency: 'USD' },
      { ownerId: 'a', period: '2026-12', target: 1000, currency: 'USD' },
      { ownerId: 'team', period: '2026-Q4', target: 4000, currency: 'USD' },
    ], deals, convert);
    expect(rows[0]).toMatchObject({ ownerId: 'team', target: 4000, won: 1000, commit: 1500, attainment: 0.25, projected: 2500, gap: 3000, excluded: 1 });
    expect(rows.find((r) => r.ownerId === 'a')).toMatchObject({ target: 2000, won: 1000, attainment: 0.5, projected: 1500 });
    expect(rows.find((r) => r.ownerId === 'b')).toMatchObject({ target: null, attainment: null, gap: null });
  });
});

describe('quote PDF', () => {
  it('builds a multi-page PDF', async () => {
    const items = Array.from({ length: 60 }, (_, i) => ({ description: `Item ${i} ₹`, quantity: 1, unitPrice: 10, discountPct: 0, taxRate: 0.2, lineTotal: 10 }));
    const pdf = await quotePdf({ number: 'Q-1', currency: 'INR', subtotal: 600, taxTotal: 120, total: 720, createdAt: '2026-12-01' }, items);
    expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
    expect(pdf.toString('latin1').match(/\/Type \/Page\b/g)!.length).toBeGreaterThan(1);
  });
});
