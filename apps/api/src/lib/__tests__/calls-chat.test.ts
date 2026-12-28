import { describe, expect, it, vi } from 'vitest';

vi.mock('../../shared.js', () => ({ sharedDb: {}, sharedLlm: {}, sharedQueueService: {}, sharedAuditService: {} }));
vi.mock('../../workers/email-worker.js', () => ({ sendEmail: vi.fn() }));

import { dial, pressToAccept, toE164, voicemail } from '../phone.js';
import { contactDetails, keepKnownLinks, plain, readAnswer, searchWords } from '../chat.js';
import { chatPage, widgetScript } from '../chat-page.js';

describe('phone numbers', () => {
  it.each([
    ['+44 20 7946 0000', '1', '+442079460000'], ['(415) 555-0100', '1', '+14155550100'], ['1-415-555-0100', '1', '+14155550100'], ['020 7946 0000', '44', '+442079460000'],
    ['+44 (0)20 7946 0000', '1', '+442079460000'], ['0044 20 7946 0000', '91', '+442079460000'], ['98765 43210', '91', '+919876543210'], ['06 1234 5678', '39', '+390612345678'],
    ['415-555-0100 ext 12', '1', '+14155550100'], ['1-800-FLOWERS', '1', null], ['12', '1', null], ['', '1', null], [null, '44', null],
  ])('%s with %s', (raw, cc, out) => expect(toE164(raw, cc)).toBe(out));
});

describe('call instructions', () => {
  it('escapes names that are read out', () => {
    expect(pressToAccept({ language: 'en-US' }, 'Call to </Say><Dial>+1900</Dial>', 'https://x/a')).not.toContain('<Dial>');
  });
  it('records only when asked to', () => {
    const base = { to: '+1', action: 'a', seconds: 20 };
    expect(dial(base)).not.toContain('record');
    expect(dial({ ...base, recording: 'https://x/r', before: 'https://x/n' })).toMatch(/record="record-from-answer-dual".*<Number url="https:\/\/x\/n">/);
    expect(voicemail({ language: 'de-DE' }, 'Hallo', 'a', 'r')).toContain('playBeep="true"');
  });
});

describe('website chat', () => {
  it.each([
    ['I am Dana, dana.doe@Example.co.uk.', { email: 'dana.doe@example.co.uk' }], ['call +49 30 1234 5678 please', { phone: '+49 30 1234 5678' }],
    ['a@b.co 9876543210', { email: 'a@b.co', phone: '9876543210' }], ['on 2026-12-28 at 10', {}], ['card 4111 1111 1111 1111', {}], ['order 12345', {}], ['a@b', {}],
  ])('%s', (text, out) => expect(contactDetails(text)).toEqual(out));

  it('drops links that the company did not write', () => {
    expect(keepKnownLinks('See https://acme.test/pricing. Or https://evil.test/x now', 'More: https://acme.test/pricing')).toBe('See https://acme.test/pricing. Or now');
  });
  it('reads the answer and only trusts a name the visitor typed', () => {
    expect(readAnswer('{"reply":"Hi Dana","handoff":true,"name":"Dana"}', '', "I'm dana")).toEqual({ reply: 'Hi Dana', handoff: true, name: 'Dana' });
    expect(readAnswer('{"reply":"Hi","handoff":"yes","name":"Bob"}', '', 'hello')).toEqual({ reply: 'Hi', handoff: false });
    expect(readAnswer('Just text', '', '')).toEqual({ reply: 'Just text', handoff: false });
    expect(readAnswer('{"broken', '', '')).toBeNull();
  });
  it('turns articles into text', () => expect(plain('<h1>A &amp; B</h1><p>One<br>two</p><script>x</script>')).toBe('A & B\nOne\ntwo'));
  it('finds words in any script', () => expect(searchWords("What's the Preis für größe 42? सेवा")).toEqual(expect.arrayContaining(['what', 'preis', 'größe'])));
  it('cannot be broken out of by a title or greeting', () => {
    const w = { publicKey: 'k', title: '</script><img src=x>', greeting: '</script><script>alert(1)</script>', color: '#4f46e5', ai: true };
    const html = chatPage(w);
    expect(html.match(/<\/script>/g)).toHaveLength(1);
    expect(html).not.toContain('<img');
    expect(widgetScript(w, 'https://x/')).not.toContain('</script>');
    // Both are written as text, so make sure that they are valid scripts.
    expect(() => new Function(widgetScript(w, 'https://x/'))).not.toThrow();
    expect(() => new Function(html.split('<script>')[1]!.split('</script>')[0]!)).not.toThrow();
  });
});
