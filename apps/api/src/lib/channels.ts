/**
 * Chat channel connections. Credentials are encrypted at rest, and every connection has its
 * own unguessable webhook address: that address is what ties an inbound message to a tenant,
 * and the provider's signature is what proves the message is genuine.
 */
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { sharedDb } from '../shared.js';
import { esc } from './html.js';
import { decryptSecret, encryptSecret } from './secrets.js';
import { sendSystemEmail } from './system-mail.js';

type Row = Record<string, unknown>;
const rowsOf = (r: unknown): Row[] => (r as { rows?: Row[] }).rows ?? (r as Row[]) ?? [];

export const CHANNELS = ['slack', 'whatsapp', 'telegram', 'email'] as const;
export type ChannelName = (typeof CHANNELS)[number];
export type Credentials = Record<string, string>;

/** What each provider needs. Fields ending in "?" are optional. */
export const CREDENTIAL_FIELDS: Record<ChannelName, string[]> = {
  slack: ['botToken', 'signingSecret', 'appToken?'],
  whatsapp: ['accountSid', 'authToken', 'fromNumber'],
  telegram: ['botToken'],
  email: [],
};

export interface Connection {
  id: string;
  tenantId: string;
  channel: ChannelName;
  webhookKey: string;
  credentials: Credentials;
}

export interface Inbound {
  /** Provider message id, used to drop redeliveries. */
  messageId: string;
  senderId: string;
  /** Where replies go; differs from the sender on Slack and in Telegram groups. */
  replyTo: string;
  text: string;
  /** False for group chats, where answers would be visible to other people. */
  direct: boolean;
  senderName?: string;
  subject?: string;
  automatic?: boolean;
}

export const isChannel = (v: string): v is ChannelName => (CHANNELS as readonly string[]).includes(v);
export const newWebhookKey = () => randomBytes(24).toString('hex');
export const sealCredentials = (c: Credentials) => encryptSecret(JSON.stringify(c));

export function apiPublicUrl(): string {
  return (process.env['API_PUBLIC_URL'] ?? process.env['NEXT_PUBLIC_API_URL'] ?? 'http://localhost:3001').replace(/\/+$/, '');
}
export const webhookUrl = (key: string) => `${apiPublicUrl()}/hooks/channels/${key}`;

function toConnection(row: Row | undefined): Connection | null {
  if (!row) return null;
  try {
    return {
      id: String(row['id']),
      tenantId: String(row['tenantId']),
      channel: row['channelName'] as ChannelName,
      webhookKey: String(row['webhookKey'] ?? ''),
      credentials: JSON.parse(decryptSecret(String(row['credentialsRef']))) as Credentials,
    };
  } catch {
    // Saved before credentials were encrypted, or with another key: it has to be reconnected.
    console.warn(`[channels] cannot read credentials of ${String(row['channelName'])} for tenant ${String(row['tenantId'])}; reconnect it`);
    return null;
  }
}

export async function connectionByKey(key: string): Promise<Connection | null> {
  if (!/^[0-9a-f]{48}$/.test(key)) return null;
  return toConnection(rowsOf(await sharedDb.execute(sql`
    SELECT * FROM "channelConfigs" WHERE "webhookKey" = ${key} AND enabled
  `))[0]);
}

export async function connectionFor(tenantId: string, channel: string): Promise<Connection | null> {
  return toConnection(rowsOf(await sharedDb.execute(sql`
    SELECT * FROM "channelConfigs" WHERE "tenantId"::text = ${tenantId} AND "channelName" = ${channel} AND enabled
  `))[0]);
}

export async function slackSocketConnections(): Promise<Connection[]> {
  const rows = rowsOf(await sharedDb.execute(sql`SELECT * FROM "channelConfigs" WHERE "channelName" = 'slack' AND enabled`));
  return rows.map(toConnection).filter((c): c is Connection => Boolean(c?.credentials['appToken']));
}

// ── Verifying and reading webhooks ────────────────────────────

function same(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/** Telegram echoes this value in a header; derived so that it never has to be stored. */
export const telegramSecret = (c: Pick<Connection, 'webhookKey' | 'credentials'>) =>
  createHmac('sha256', c.credentials['botToken'] ?? '').update(c.webhookKey).digest('hex');

export function twilioSignature(authToken: string, url: string, params: Record<string, string>): string {
  const data = Object.keys(params).sort().reduce((acc, k) => acc + k + params[k], url);
  return createHmac('sha1', authToken).update(data).digest('base64');
}

export function slackSignature(signingSecret: string, timestamp: string, body: string): string {
  return `v0=${createHmac('sha256', signingSecret).update(`v0:${timestamp}:${body}`).digest('hex')}`;
}

/** Is this request really from the provider? */
export function verifyWebhook(conn: Connection, header: (name: string) => string | undefined, body: string): boolean {
  const c = conn.credentials;
  switch (conn.channel) {
    case 'slack': {
      const ts = header('x-slack-request-timestamp') ?? '';
      // Old but correctly signed requests are replays.
      if (!(Math.abs(Date.now() / 1000 - Number(ts)) <= 300)) return false;
      return Boolean(c['signingSecret']) && same(header('x-slack-signature') ?? '', slackSignature(c['signingSecret']!, ts, body));
    }
    case 'whatsapp': {
      const params = Object.fromEntries(new URLSearchParams(body));
      return Boolean(c['authToken']) && same(header('x-twilio-signature') ?? '', twilioSignature(c['authToken']!, webhookUrl(conn.webhookKey), params));
    }
    case 'telegram':
      return Boolean(c['botToken']) && same(header('x-telegram-bot-api-secret-token') ?? '', telegramSecret(conn));
    case 'email':
      // Mail forwarders do not sign, so the secret address is the only proof. That is why
      // email can open tickets but can never act as a member of staff.
      return true;
  }
}

const str = (v: unknown) => (typeof v === 'string' ? v : v == null ? '' : String(v));

export function slackEvent(event: Row | undefined): Inbound | null {
  if (!event || event['type'] !== 'message' || event['bot_id'] || event['subtype'] || !event['user']) return null;
  return {
    messageId: `${str(event['channel'])}-${str(event['ts'])}`,
    senderId: str(event['user']),
    replyTo: str(event['channel']),
    text: str(event['text']).trim(),
    direct: event['channel_type'] === 'im',
  };
}

/** Normalise a verified webhook body. Null means there is nothing to handle. */
export function parseWebhook(channel: ChannelName, body: string): Inbound | null {
  if (channel === 'whatsapp') {
    const p = Object.fromEntries(new URLSearchParams(body)) as Record<string, string>;
    const from = str(p['From']).replace(/^whatsapp:/i, '');
    if (!from || !p['MessageSid']) return null;
    return { messageId: p['MessageSid'], senderId: from, replyTo: from, text: str(p['Body']).trim(), direct: true, senderName: p['ProfileName'] };
  }
  let json: Row;
  try {
    json = JSON.parse(body) as Row;
  } catch {
    return null;
  }
  if (channel === 'slack') return json['type'] === 'event_callback' ? slackEvent(json['event'] as Row) : null;
  if (channel === 'telegram') {
    const m = json['message'] as Row | undefined;
    const from = m?.['from'] as Row | undefined;
    const chat = m?.['chat'] as Row | undefined;
    if (!m || !from || !chat || from['is_bot']) return null;
    return {
      messageId: str(json['update_id']),
      senderId: str(from['id']),
      replyTo: str(chat['id']),
      text: str(m['text'] ?? m['caption']).trim(),
      direct: chat['type'] === 'private',
      senderName: [from['first_name'], from['last_name']].filter(Boolean).join(' '),
    };
  }
  const from = str(json['from'] ?? json['From']);
  const address = from.match(/[^\s<>"]+@[^\s<>"]+/)?.[0]?.toLowerCase();
  if (!address) return null;
  const text = str(json['text'] ?? json['TextBody']) || str(json['html'] ?? json['HtmlBody']).replace(/<(style|script)[\s\S]*?<\/\1>/gi, '').replace(/<[^>]+>/g, ' ');
  const auto = str(json['autoSubmitted'] ?? (json['headers'] as Row | undefined)?.['auto-submitted']).toLowerCase();
  return {
    messageId: str(json['messageId'] ?? json['MessageID']) || createHmac('sha256', address).update(body).digest('hex'),
    senderId: address,
    replyTo: address,
    text: text.trim(),
    direct: true,
    senderName: from.replace(/<.*>/, '').replace(/"/g, '').trim() || undefined,
    subject: str(json['subject'] ?? json['Subject']) || undefined,
    automatic: (auto !== '' && auto !== 'no') || /^(mailer-daemon|postmaster|no-?reply)@/i.test(address),
  };
}

// ── Talking to providers ──────────────────────────────────────

async function call(url: string, init: RequestInit): Promise<Row> {
  const res = await fetch(url, { ...init, signal: AbortSignal.timeout(15_000) });
  const data = (await res.json().catch(() => ({}))) as Row;
  // Slack and Telegram report failures in the body, sometimes with status 200.
  if (!res.ok || data['ok'] === false) {
    throw new Error(str(data['error'] ?? data['description'] ?? data['message']) || `HTTP ${res.status}`);
  }
  return data;
}

const postJson = (url: string, body: Row, headers: Record<string, string> = {}) =>
  call(url, { method: 'POST', headers: { 'Content-Type': 'application/json; charset=utf-8', ...headers }, body: JSON.stringify(body) });
const twilio = (c: Credentials) => ({
  base: `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(c['accountSid'] ?? '')}`,
  headers: { Authorization: `Basic ${Buffer.from(`${c['accountSid']}:${c['authToken']}`).toString('base64')}` },
});

/** Split long answers at line breaks so that no provider rejects them. */
export function chunks(text: string, max: number): string[] {
  const out: string[] = [];
  let rest = text;
  while (rest.length > max) {
    const cut = rest.lastIndexOf('\n', max);
    const at = cut > max / 2 ? cut : max;
    out.push(rest.slice(0, at));
    rest = rest.slice(at).replace(/^\n/, '');
  }
  return rest ? [...out, rest] : out;
}

export async function deliver(conn: Connection, to: string, text: string, subject?: string): Promise<void> {
  const c = conn.credentials;
  if (conn.channel === 'slack') {
    for (const part of chunks(text, 3500)) {
      await postJson('https://slack.com/api/chat.postMessage', { channel: to, text: part }, { Authorization: `Bearer ${c['botToken']}` });
    }
  } else if (conn.channel === 'telegram') {
    for (const part of chunks(text, 4000)) {
      await postJson(`https://api.telegram.org/bot${c['botToken']}/sendMessage`, { chat_id: to, text: part });
    }
  } else if (conn.channel === 'whatsapp') {
    const t = twilio(c);
    const number = (v: string) => `whatsapp:${v.replace(/[^\d+]/g, '')}`;
    for (const part of chunks(text, 1500)) {
      await call(`${t.base}/Messages.json`, {
        method: 'POST',
        headers: t.headers,
        body: new URLSearchParams({ From: number(c['fromNumber'] ?? ''), To: number(to), Body: part }),
      });
    }
  } else {
    await deliverEmail(conn.tenantId, to, subject, text);
  }
}

export async function deliverEmail(tenantId: string, to: string, subject: string | undefined, text: string): Promise<void> {
  const sent = await sendSystemEmail(tenantId, to, subject ?? 'Message from support', `<p>${esc(text).replace(/\n/g, '<br>')}</p>`, 'channel.send_message');
  if (!sent) throw new Error('Email could not be sent. Check the SMTP settings.');
}

/** Try the credentials before saving them. Returns a label for the connected account. */
export async function testCredentials(channel: ChannelName, c: Credentials): Promise<string> {
  if (channel === 'slack') {
    const r = await postJson('https://slack.com/api/auth.test', {}, { Authorization: `Bearer ${c['botToken']}` });
    return str(r['team']);
  }
  if (channel === 'telegram') {
    const r = await call(`https://api.telegram.org/bot${c['botToken']}/getMe`, {});
    return `@${str((r['result'] as Row)['username'])}`;
  }
  if (channel === 'whatsapp') {
    const t = twilio(c);
    await call(`${t.base}.json`, { headers: t.headers });
    return str(c['fromNumber']).replace(/^whatsapp:/i, '');
  }
  return 'Email';
}

/** Telegram lets us register the address ourselves; the others need it pasted in their console. */
export async function registerTelegramWebhook(conn: Connection): Promise<void> {
  await postJson(`https://api.telegram.org/bot${conn.credentials['botToken']}/setWebhook`, {
    url: webhookUrl(conn.webhookKey),
    secret_token: telegramSecret(conn),
    allowed_updates: ['message'],
  });
}

export async function removeTelegramWebhook(conn: Connection): Promise<void> {
  await postJson(`https://api.telegram.org/bot${conn.credentials['botToken']}/deleteWebhook`, {});
}
