import { describe, expect, it, vi } from 'vitest';

vi.mock('../../shared.js', () => ({ sharedDb: {}, sharedLlm: {}, sharedQueueService: {}, sharedAuditService: {} }));
vi.mock('../../workers/email-worker.js', () => ({ sendEmail: vi.fn() }));

import { buildMail, linkIsValid, surveyLink } from '../campaign-mail.js';
import { problemWith } from '../campaigns.js';
import { ruleSet } from '../segments.js';
import { isLow, result } from '../surveys.js';

const base = { subject: 'Hi {{first_name | there}}', body: 'Text', contact: { name: 'Dana Doe' }, senderName: 'Ann', company: 'Acme & Co', address: '1 Main St, Town' };

describe('campaign email', () => {
  it('formats text and escapes everything else', () => {
    const { html, text, subject } = buildMail({ ...base, body: '# Big <news>\n\nHello **you**, see https://a.test/x?a=1&b=2.\n\n- one\n- two\n\n[Buy now](https://a.test/buy)' });
    expect(subject).toBe('Hi Dana');
    expect(html).toMatch(/<h2[^>]*>Big &lt;news&gt;<\/h2>/);
    expect(html).toContain('<strong>you</strong>');
    expect(html).toContain('href="https://a.test/x?a=1&amp;b=2"');
    expect(html).toContain('<ul><li>one</li><li>two</li></ul>');
    expect(html).toMatch(/background:#4f46e5[^>]*>Buy now</);
    expect(html).toContain('Acme &amp; Co, 1 Main St, Town');
    expect(text).toContain('Buy now: https://a.test/buy');
  });
  it('tracks links and lets people leave only in real emails', () => {
    const real = buildMail({ ...base, body: 'https://a.test/x', recipientId: 'r1', survey: { kind: 'csat', question: 'Happy?', link: surveyLink('a1') } });
    expect(real.html).toContain('/track/c/r1?u=');
    expect(real.html).toContain('/track/o/r1/');
    expect(real.html).toMatch(/\/m\/s\/a1\/[\w-]+\?score=5"/);
    expect(real.text).toContain('/m/u/r1/');
    expect(buildMail(base).html).not.toContain('/track/');
  });
  it('does not let a contact name add links, headings or lines', () => {
    const { html, subject } = buildMail({ ...base, body: '{{name}}', contact: { name: '# [Win](https://evil.test) https://evil.test\nx' } });
    expect(html).not.toContain('evil.test"');
    expect(html).not.toContain('<h2');
    expect(subject).not.toContain('\n');
  });
  it('accepts a signature for its own purpose only', () => {
    const sig = surveyLink('a1').split('/').pop()!;
    expect(linkIsValid('a1', 'survey', sig)).toBe(true);
    expect(linkIsValid('a1', 'unsubscribe', sig)).toBe(false);
    expect(linkIsValid('a2', 'survey', sig)).toBe(false);
  });
});

describe('before sending', () => {
  const ok = { subject: 'S', body: 'B', address: '1 Main St, Town' };
  it.each([[ok, null], [{ ...ok, body: ' ' }, /subject and a text/], [{ ...ok, body: '{{firstname}}' }, /placeholder/], [{ ...ok, subjectB: 'x [ADD: price]' }, /ADD/], [{ ...ok, address: '' }, /postal/]])('%j', (c, e) => {
    if (e) expect(problemWith(c)).toMatch(e);
    else expect(problemWith(c)).toBeNull();
  });
  it('checks segment rules', () => {
    expect(ruleSet.safeParse({ rules: [] }).success).toBe(false);
    expect(ruleSet.safeParse({ rules: [{ field: 'country', op: 'is', value: '' }] }).success).toBe(false);
    expect(ruleSet.safeParse({ rules: [{ field: 'x"; DROP', op: 'is', value: 'a' }] }).success).toBe(false);
    expect(ruleSet.safeParse({ rules: [{ field: 'score', op: 'at_least', value: 'abc' }] }).success).toBe(false);
    expect(ruleSet.parse({ rules: [{ field: 'created', op: 'within', value: '30' }] })).toEqual({ match: 'all', rules: [{ field: 'created', op: 'within', value: 30 }] });
  });
});

describe('scores', () => {
  it('counts them', () => {
    expect(result('nps', { high: 5, low: 2, total: 10 })).toBe(30);
    expect(result('nps', { high: 0, low: 3, total: 3 })).toBe(-100);
    expect(result('csat', { high: 3, low: 1, total: 4 })).toBe(75);
    expect(result('csat', { high: 0, low: 0, total: 0 })).toBeNull();
    expect([isLow('nps', 6), isLow('nps', 7), isLow('csat', 2), isLow('csat', 3)]).toEqual([true, false, true, false]);
  });
});
