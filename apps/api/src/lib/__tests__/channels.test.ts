import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../shared.js', () => ({ sharedDb: { execute: vi.fn() }, sharedQueueService: { enqueue: vi.fn() } }));
vi.mock('../../workers/email-worker.js', () => ({ sendEmail: vi.fn() }));

import { chunks, parseWebhook, slackEvent, slackSignature, telegramSecret, twilioSignature, verifyWebhook, webhookUrl, type Connection } from '../channels.js';
import { isPrivateAddress } from '../safe-fetch.js';

const key = 'a'.repeat(48);
const conn = (channel: Connection['channel'], credentials: Record<string, string>): Connection => ({ id: '1', tenantId: 't', channel, webhookKey: key, credentials });
const headers = (h: Record<string, string>) => (name: string) => h[name.toLowerCase()];

beforeEach(() => vi.stubEnv('API_PUBLIC_URL', 'https://api.example.com/'));

describe('webhook signatures', () => {
  it("follows Twilio's published example", () => {
    // https://www.twilio.com/docs/usage/security: parameters sorted by name, appended to the URL.
    const params = { CallSid: 'CA1234567890ABCDE', Caller: '+14158675309', Digits: '1234', From: '+14158675309', To: '+18005551212' };
    expect(twilioSignature('12345', 'https://mycompany.com/myapp.php?foo=1&bar=2', params)).toBe('RSOYDt4T1cUTdK1PDd93/VVr8B8=');
  });
  it('accepts genuine WhatsApp messages and refuses changed ones', () => {
    const c = conn('whatsapp', { authToken: 'tok' });
    const body = 'From=whatsapp%3A%2B1555&Body=Hi+there&MessageSid=SM1';
    const sig = twilioSignature('tok', webhookUrl(key), { From: 'whatsapp:+1555', Body: 'Hi there', MessageSid: 'SM1' });
    expect(verifyWebhook(c, headers({ 'x-twilio-signature': sig }), body)).toBe(true);
    expect(verifyWebhook(c, headers({ 'x-twilio-signature': sig }), body.replace('Hi', 'No'))).toBe(false);
    expect(verifyWebhook(c, headers({}), body)).toBe(false);
  });
  it('refuses replayed Slack requests', () => {
    const c = conn('slack', { signingSecret: 's' });
    const now = String(Math.floor(Date.now() / 1000));
    const old = String(Number(now) - 600);
    const signed = (ts: string) => headers({ 'x-slack-request-timestamp': ts, 'x-slack-signature': slackSignature('s', ts, '{}') });
    expect(verifyWebhook(c, signed(now), '{}')).toBe(true);
    expect(verifyWebhook(c, signed(old), '{}')).toBe(false);
    expect(verifyWebhook(c, headers({ 'x-slack-signature': slackSignature('s', '', '{}') }), '{}')).toBe(false);
  });
  it('refuses everything when the secret is missing', () => {
    expect(verifyWebhook(conn('slack', {}), headers({ 'x-slack-request-timestamp': String(Date.now() / 1000) }), '{}')).toBe(false);
    expect(verifyWebhook(conn('whatsapp', {}), headers({}), '')).toBe(false);
    expect(verifyWebhook(conn('telegram', {}), headers({}), '{}')).toBe(false);
  });
  it('checks the Telegram secret token', () => {
    const c = conn('telegram', { botToken: '1:x' });
    expect(verifyWebhook(c, headers({ 'x-telegram-bot-api-secret-token': telegramSecret(c) }), '{}')).toBe(true);
    expect(verifyWebhook(c, headers({ 'x-telegram-bot-api-secret-token': 'nope' }), '{}')).toBe(false);
  });
});

describe('reading messages', () => {
  it('ignores bots, edits and marks group chats', () => {
    const e = { type: 'message', user: 'U1', channel: 'D1', channel_type: 'im', ts: '1.2', text: ' hi ' };
    expect(slackEvent(e)).toMatchObject({ senderId: 'U1', replyTo: 'D1', text: 'hi', direct: true });
    expect(slackEvent({ ...e, bot_id: 'B1' })).toBeNull();
    expect(slackEvent({ ...e, subtype: 'message_changed' })).toBeNull();
    expect(slackEvent({ ...e, channel_type: 'channel' })?.direct).toBe(false);
  });
  it('reads WhatsApp and Telegram messages', () => {
    expect(parseWebhook('whatsapp', 'From=whatsapp%3A%2B1555&Body=Hi&MessageSid=SM1')).toMatchObject({ senderId: '+1555', messageId: 'SM1' });
    const tg = { update_id: 5, message: { text: 'yo', from: { id: 7, first_name: 'Al' }, chat: { id: -9, type: 'group' } } };
    expect(parseWebhook('telegram', JSON.stringify(tg))).toMatchObject({ senderId: '7', replyTo: '-9', direct: false, senderName: 'Al' });
    expect(parseWebhook('telegram', 'not json')).toBeNull();
  });
  it('recognises automatic emails', () => {
    const mail = (o: object) => parseWebhook('email', JSON.stringify({ From: 'Dana <Dana@Cust.test>', TextBody: 'x', ...o }));
    expect(mail({})).toMatchObject({ senderId: 'dana@cust.test', senderName: 'Dana', automatic: false });
    expect(mail({ headers: { 'auto-submitted': 'auto-replied' } })?.automatic).toBe(true);
    expect(mail({ From: 'MAILER-DAEMON@x.test' })?.automatic).toBe(true);
  });
});

it('splits long answers without losing text', () => {
  const text = Array.from({ length: 50 }, (_, i) => `line ${i}`).join('\n');
  const parts = chunks(text, 100);
  expect(parts.every((p) => p.length <= 100)).toBe(true);
  expect(parts.join('\n')).toBe(text);
});

it('knows private addresses', () => {
  for (const ip of ['127.0.0.1', '10.1.1.1', '172.20.0.1', '192.168.1.1', '169.254.169.254', '::1', 'fd00::1', '::ffff:127.0.0.1', '0.0.0.0']) expect(isPrivateAddress(ip), ip).toBe(true);
  for (const ip of ['8.8.8.8', '172.32.0.1', '2606:4700::1']) expect(isPrivateAddress(ip), ip).toBe(false);
});
