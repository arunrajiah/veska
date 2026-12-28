// Two-way mailbox sync. Reads a user's Inbox and Sent folders over IMAP and logs
// messages exchanged with known CRM contacts on their timeline. Mail that does not
// involve a CRM contact is never stored. Sending goes through the same account's SMTP.

import { takeReport } from './bounces.js';
import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { ImapFlow } from 'imapflow';
import { simpleParser } from 'mailparser';
import nodemailer from 'nodemailer';
import { sharedDb } from '../shared.js';
import { ConnectionError, accessToken, type Provider } from './connections.js';
import { decryptSecret } from './secrets.js';
import { stopSequencesOnReply } from './sequence-runner.js';
import { VESKA_HEADER } from '../workers/email-worker.js';

type Row = Record<string, unknown>;
const rowsOf = (r: unknown): Row[] => ((r as { rows?: Row[] }).rows ?? (r as Row[])) ?? [];

export const BACKFILL_DAYS = 30;
const BATCH = 200;
const MAX_BATCHES = 10; // per folder per run; the next run carries on from the cursor
const MAX_SOURCE_BYTES = 1_000_000;
export const SYNC_INTERVAL_MIN = 5;

export interface MailAccount {
  email: string;
  displayName?: string | null;
  imapHost: string;
  imapPort: number;
  smtpHost: string;
  smtpPort: number;
  username: string;
  password: string;
  /** Set instead of a password when the person signed in with Google or Microsoft. */
  accessToken?: string;
  /** Microsoft only: sends through Graph, since SMTP is off for most companies. */
  graphToken?: string;
}

export const PROVIDERS = {
  gmail: { label: 'Gmail / Google Workspace', imapHost: 'imap.gmail.com', imapPort: 993, smtpHost: 'smtp.gmail.com', smtpPort: 465, help: 'Turn on 2-Step Verification, then create an app password at myaccount.google.com/apppasswords.' },
  icloud: { label: 'iCloud Mail', imapHost: 'imap.mail.me.com', imapPort: 993, smtpHost: 'smtp.mail.me.com', smtpPort: 587, help: 'Create an app-specific password at account.apple.com.' },
  yahoo: { label: 'Yahoo Mail', imapHost: 'imap.mail.yahoo.com', imapPort: 993, smtpHost: 'smtp.mail.yahoo.com', smtpPort: 465, help: 'Create an app password in Yahoo account security.' },
  zoho: { label: 'Zoho Mail', imapHost: 'imap.zoho.com', imapPort: 993, smtpHost: 'smtp.zoho.com', smtpPort: 465, help: 'Turn on IMAP access in Zoho Mail settings. Accounts outside the US region use a different host.' },
  fastmail: { label: 'Fastmail', imapHost: 'imap.fastmail.com', imapPort: 993, smtpHost: 'smtp.fastmail.com', smtpPort: 465, help: 'Create an app password in Fastmail privacy and security settings.' },
} as const;

// ── Mail source (IMAP) ────────────────────────────────────────

export interface MailHeader {
  uid: number;
  messageId: string | null;
  references: string[]; // In-Reply-To and References, newest last
  from: string;
  to: string[]; // To and Cc
  subject: string;
  date: Date;
  fromVeska: boolean;
  autoReply: boolean;
  /** A delivery report from a mail server. */
  report?: boolean;
}

export interface MailSource {
  folders(): Promise<Array<{ kind: 'inbox' | 'sent'; path: string }>>;
  open(path: string): Promise<{ uidValidity: string; uidNext: number }>;
  /** Headers with uid > sinceUid (or newer than sinceDate when there is no cursor), lowest uid first. */
  list(q: { sinceUid: number | null; sinceDate: Date; limit: number }): Promise<MailHeader[]>;
  text(uid: number): Promise<string>;
  raw?(uid: number): Promise<string>;
  close(): Promise<void>;
}

const isLoopback = (host: string) => /^(localhost|127\.0\.0\.1|::1)$/.test(host);

const idsIn = (s: string | undefined) => s?.match(/<[^<>\s]+>/g) ?? [];

/** Parse a raw header block into a lower-cased, unfolded map (last value wins). */
export function parseHeaders(raw: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of raw.replace(/\r?\n[ \t]+/g, ' ').split(/\r?\n/)) {
    const i = line.indexOf(':');
    if (i > 0) out[line.slice(0, i).trim().toLowerCase()] = line.slice(i + 1).trim();
  }
  return out;
}

export function isAutoReply(h: Record<string, string>): boolean {
  const auto = h['auto-submitted']?.toLowerCase();
  return (!!auto && auto !== 'no') || !!h['x-autoreply'] || !!h['x-autorespond'] || /^(bulk|auto_reply|junk)$/i.test(h['precedence'] ?? '');
}

const imapAuth = (a: MailAccount) => (a.accessToken ? { user: a.username, accessToken: a.accessToken } : { user: a.username, pass: a.password });

export async function openImap(a: MailAccount): Promise<MailSource> {
  const client = new ImapFlow({
    host: a.imapHost,
    port: a.imapPort,
    secure: a.imapPort === 993,
    // Never send the password in clear text, except to a server on this machine.
    ...(a.imapPort === 993 || isLoopback(a.imapHost) ? {} : { doSTARTTLS: true }),
    auth: imapAuth(a),
    logger: false,
    connectionTimeout: 15_000,
    greetingTimeout: 15_000,
    socketTimeout: 60_000,
  });
  // Without a listener a dropped connection would crash the process.
  client.on('error', () => undefined);
  await client.connect();
  return {
    async folders() {
      const all = await client.list();
      const sent = all.find((f) => f.specialUse === '\\Sent') ?? all.find((f) => /(^|[./])sent( items| mail| messages)?$/i.test(f.path));
      return [{ kind: 'inbox', path: 'INBOX' }, ...(sent ? [{ kind: 'sent' as const, path: sent.path }] : [])];
    },
    async open(path) {
      const m = await client.mailboxOpen(path, { readOnly: true });
      return { uidValidity: String(m.uidValidity), uidNext: Number(m.uidNext) };
    },
    async list({ sinceUid, sinceDate, limit }) {
      const found = await client.search(sinceUid === null ? { since: sinceDate } : { uid: `${sinceUid + 1}:*` }, { uid: true });
      // "n:*" always includes the last message, even when its uid is below n.
      const uids = (found || []).filter((u) => sinceUid === null || u > sinceUid).sort((x, y) => x - y).slice(0, limit);
      if (!uids.length) return [];
      const out: MailHeader[] = [];
      for await (const m of client.fetch(uids, { uid: true, envelope: true, internalDate: true, headers: true }, { uid: true })) {
        const h = parseHeaders(m.headers?.toString('utf8') ?? '');
        const addr = (l: Array<{ address?: string }> | undefined) => (l ?? []).map((x) => (x.address ?? '').toLowerCase()).filter(Boolean);
        out.push({
          uid: m.uid,
          messageId: m.envelope?.messageId ?? null,
          references: [...idsIn(h['references']), ...idsIn(h['in-reply-to'])],
          from: addr(m.envelope?.from)[0] ?? '',
          to: [...addr(m.envelope?.to), ...addr(m.envelope?.cc)],
          subject: m.envelope?.subject ?? '',
          date: new Date(m.internalDate ?? m.envelope?.date ?? Date.now()),
          fromVeska: VESKA_HEADER.toLowerCase() in h,
          autoReply: isAutoReply(h),
          report: /^multipart\/report/i.test(h['content-type'] ?? ''),
        });
      }
      return out.sort((x, y) => x.uid - y.uid);
    },
    async text(uid) {
      const m = await client.fetchOne(String(uid), { source: { maxLength: MAX_SOURCE_BYTES } }, { uid: true });
      if (!m || !m.source) return '';
      return (await simpleParser(m.source, { skipImageLinks: true })).text ?? '';
    },
    async raw(uid) {
      const m = await client.fetchOne(String(uid), { source: { maxLength: MAX_SOURCE_BYTES } }, { uid: true });
      return m && m.source ? m.source.toString('utf8') : '';
    },
    async close() {
      await client.logout().catch(() => client.close());
    },
  };
}

// ── Text clean-up ─────────────────────────────────────────────

/** Postgres text cannot hold NUL characters. */
const noNul = (s: string) => s.split('\0').join('');

/** Keep only the new part of a reply, dropping the quoted thread below it. */
export function stripQuoted(text: string): string {
  const t = noNul(text).replace(/\r\n/g, '\n');
  const cut = [
    /^On [^\n]{5,200}(\n[^\n]{0,120})?wrote:\s*$/m,
    /^-{2,}\s*(Original|Forwarded) Message\s*-{2,}/im,
    /^_{10,}\s*$/m,
    /^From: [^\n]+\n(Sent|Date): /m,
    /^(>[^\n]*\n?){2,}/m,
  ].map((re) => t.search(re)).filter((i) => i > 0);
  const head = (cut.length ? t.slice(0, Math.min(...cut)) : t).trim();
  return (head || t.trim()).slice(0, 5000);
}

// ── Sync ──────────────────────────────────────────────────────

type Cursors = Partial<Record<'inbox' | 'sent', { uidValidity: string; lastUid: number }>>;

/** Known contacts among these addresses, most recently updated first per address. */
async function matchContacts(tenantId: string, addresses: string[]): Promise<Map<string, string>> {
  const unique = [...new Set(addresses.filter(Boolean))];
  if (!unique.length) return new Map();
  const found = rowsOf(await sharedDb.execute(sql`
    SELECT DISTINCT ON (lower(email)) lower(email) AS email, id FROM "crmContacts"
    WHERE "tenantId" = ${tenantId} AND lower(email) IN (SELECT jsonb_array_elements_text(${JSON.stringify(unique)}::jsonb))
    ORDER BY lower(email), "updatedAt" DESC
  `));
  return new Map(found.map((r) => [String(r['email']), String(r['id'])]));
}

/** The deal a message belongs to: the thread's deal, else the contact's only open deal. */
async function dealFor(tenantId: string, contactId: string, references: string[]): Promise<string | null> {
  const r = rowsOf(await sharedDb.execute(sql`
    SELECT COALESCE(
      (SELECT "dealId" FROM "crmActivities" WHERE "tenantId" = ${tenantId} AND "dealId" IS NOT NULL
        AND "messageId" IN (SELECT jsonb_array_elements_text(${JSON.stringify(references.slice(-50))}::jsonb)) ORDER BY "createdAt" DESC LIMIT 1),
      (SELECT min(id) FROM "crmDeals" WHERE "tenantId" = ${tenantId} AND "contactId" = ${contactId} AND status = 'open' HAVING count(*) = 1)
    ) AS id
  `))[0];
  return (r?.['id'] as string | null) ?? null;
}

export async function logEmail(e: {
  tenantId: string; ownerId: string | null; contactId: string; address: string; messageId: string; references: string[];
  direction: 'inbound' | 'outbound'; subject: string; body: string; date: Date; dealId?: string | null; metadata?: Row;
}): Promise<string | null> {
  const dealId = e.dealId !== undefined ? e.dealId : await dealFor(e.tenantId, e.contactId, e.references);
  const at = e.date.toISOString();
  const row = rowsOf(await sharedDb.execute(sql`
    INSERT INTO "crmActivities" ("tenantId", type, subject, body, "contactId", "dealId", "ownerId", "completedAt", "createdAt", metadata, "externalId", "messageId")
    VALUES (${e.tenantId}, 'email', ${noNul(e.subject).slice(0, 500) || '(no subject)'}, ${e.body}, ${e.contactId}, ${dealId}, ${e.ownerId},
      ${at}::timestamptz, ${at}::timestamptz,
      ${JSON.stringify({ direction: e.direction, references: e.references.slice(-20), ...e.metadata })}::jsonb,
      ${`${e.messageId}#${e.address}`}, ${e.messageId})
    ON CONFLICT ("tenantId", "externalId") WHERE "externalId" IS NOT NULL DO NOTHING
    RETURNING id
  `))[0];
  return row ? String(row['id']) : null;
}

/** Sync one mailbox from its cursors. Returns how many messages were logged. */
export async function syncMailbox(box: Row, source: MailSource, now = new Date()): Promise<number> {
  const tenantId = String(box['tenantId']);
  const self = String(box['email']).toLowerCase();
  const cursors = { ...((box['cursors'] as Cursors) ?? {}) };
  let logged = 0;

  for (const folder of await source.folders()) {
    const state = await source.open(folder.path);
    const saved = cursors[folder.kind];
    // A changed uidValidity means the server renumbered the folder: start over. Dedupe keeps this safe.
    let lastUid = saved && saved.uidValidity === state.uidValidity ? saved.lastUid : null;

    for (let batch = 0; batch < MAX_BATCHES; batch++) {
      const headers = await source.list({ sinceUid: lastUid, sinceDate: new Date(now.getTime() - BACKFILL_DAYS * 86_400_000), limit: BATCH });
      const direction = folder.kind === 'inbox' ? 'inbound' as const : 'outbound' as const;
      const party = (m: MailHeader) => (direction === 'inbound' ? [m.from] : m.to).filter((a) => a && a !== self);
      const relevant = headers.filter((m) => !m.fromVeska && !(direction === 'inbound' && m.from === self));
      const contacts = await matchContacts(tenantId, relevant.flatMap(party));

      if (direction === 'inbound' && source.raw) {
        for (const m of relevant) if (m.report) await takeReport(tenantId, await source.raw(m.uid), VESKA_HEADER);
      }
      for (const m of relevant) {
        const hits = [...new Set(party(m))].filter((a) => contacts.has(a)).slice(0, 10);
        if (!hits.length) continue;
        const body = stripQuoted(await source.text(m.uid));
        const messageId = m.messageId ?? `<${folder.kind}.${state.uidValidity}.${m.uid}@${String(box['id'])}>`;
        for (const address of hits) {
          const contactId = contacts.get(address)!;
          const id = await logEmail({
            tenantId, ownerId: String(box['ownerId']), contactId, address, messageId, references: m.references, direction,
            subject: m.subject, body, date: m.date, metadata: { mailboxId: box['id'], from: m.from, ...(m.autoReply ? { autoReply: 'true' } : {}) },
          });
          if (!id) continue;
          logged++;
          // An out-of-office message is not a reply.
          if (direction === 'inbound' && !m.autoReply) await stopSequencesOnReply(tenantId, contactId, m.date);
        }
      }

      lastUid = headers.length ? headers[headers.length - 1]!.uid : (lastUid ?? Math.max(0, state.uidNext - 1));
      cursors[folder.kind] = { uidValidity: state.uidValidity, lastUid };
      await sharedDb.execute(sql`UPDATE "crmMailboxes" SET cursors = ${JSON.stringify(cursors)}::jsonb WHERE id = ${String(box['id'])}`);
      if (headers.length < BATCH) break;
    }
  }
  return logged;
}

const passwordAccount = (box: Row): MailAccount => ({
  email: String(box['email']),
  displayName: (box['displayName'] as string | null) ?? null,
  imapHost: String(box['imapHost']),
  imapPort: Number(box['imapPort']),
  smtpHost: String(box['smtpHost']),
  smtpPort: Number(box['smtpPort']),
  username: String(box['username']),
  password: box['passEncrypted'] ? decryptSecret(String(box['passEncrypted'])) : '',
});

/** Servers used after signing in with Google or Microsoft. */
export const SIGN_IN_HOSTS: Record<Provider, { imapHost: string; imapPort: number; smtpHost: string; smtpPort: number }> = {
  google: { imapHost: 'imap.gmail.com', imapPort: 993, smtpHost: 'smtp.gmail.com', smtpPort: 465 },
  microsoft: { imapHost: 'outlook.office365.com', imapPort: 993, smtpHost: 'smtp.office365.com', smtpPort: 587 },
};

/** What is needed to reach a mailbox now, with a fresh token when the person signed in. */
export async function accountOf(box: Row, purpose: 'read' | 'send' = 'read'): Promise<MailAccount> {
  const id = box['connectionId'] as string | null | undefined;
  if (!id) return passwordAccount(box);
  const a = { ...passwordAccount({ ...box, passEncrypted: null }) };
  if (a.imapHost === SIGN_IN_HOSTS.google.imapHost) return { ...a, accessToken: await accessToken(id, 'google') };
  return purpose === 'send' ? { ...a, graphToken: await accessToken(id, 'graph') } : { ...a, accessToken: await accessToken(id, 'imap') };
}

/** A readable reason for a mail server failure. */
export function mailError(err: unknown, signedIn = false): string {
  if (err instanceof ConnectionError) return err.message;
  const e = err as { authenticationFailed?: boolean; code?: string; responseText?: string; message?: string };
  if (signedIn && (e?.authenticationFailed || e?.code === 'EAUTH')) return 'The mail server refused the sign-in. Sign in again, and check that IMAP is allowed for this mailbox.';
  if (e?.authenticationFailed || e?.code === 'EAUTH') return 'The mail server rejected the username or password. Most providers need an app password here.';
  if (e?.code === 'ENOTFOUND' || e?.code === 'EDNS') return 'Mail server not found. Check the host name.';
  if (['ECONNREFUSED', 'ETIMEDOUT', 'CONNECT_TIMEOUT', 'ESOCKET', 'ECONNECTION'].includes(e?.code ?? '')) return 'Could not connect to the mail server. Check the host and port.';
  return (e?.responseText ?? e?.message ?? String(err)).slice(0, 300);
}

/**
 * Sync due mailboxes. Claiming pushes nextSyncAt out by a 15 minute lease, so
 * overlapping runs never read the same mailbox twice. Failures back off up to 6 hours.
 */
export async function syncDueMailboxes(opts: { mailboxId?: string; limit?: number; connect?: (a: MailAccount) => Promise<MailSource> } = {}): Promise<{ synced: number; logged: number; failed: number }> {
  const connect = opts.connect ?? openImap;
  const only = opts.mailboxId ?? null;
  const boxes = rowsOf(await sharedDb.execute(sql`
    UPDATE "crmMailboxes" SET "nextSyncAt" = now() + interval '15 minutes'
    WHERE id IN (
      SELECT id FROM "crmMailboxes" WHERE active AND (CASE WHEN ${only}::text IS NULL THEN "nextSyncAt" <= now() ELSE id = ${only} END)
      ORDER BY "nextSyncAt" LIMIT ${opts.limit ?? 200} FOR UPDATE SKIP LOCKED
    ) RETURNING *
  `));
  const result = { synced: 0, logged: 0, failed: 0 };
  const one = async (box: Row) => {
    const id = String(box['id']);
    let source: MailSource | undefined;
    try {
      source = await connect(await accountOf(box));
      const n = await syncMailbox(box, source);
      result.synced++;
      result.logged += n;
      await sharedDb.execute(sql`
        UPDATE "crmMailboxes" SET "lastSyncAt" = now(), "lastError" = NULL, failures = 0, synced = synced + ${n},
          "nextSyncAt" = now() + make_interval(mins => ${SYNC_INTERVAL_MIN}) WHERE id = ${id}
      `);
    } catch (err) {
      result.failed++;
      await sharedDb.execute(sql`
        UPDATE "crmMailboxes" SET "lastError" = ${mailError(err, !!box['connectionId'])}, failures = failures + 1,
          "nextSyncAt" = now() + make_interval(mins => LEAST(360, ${SYNC_INTERVAL_MIN} * power(2, LEAST(failures, 7)))::int) WHERE id = ${id}
      `);
    } finally {
      await source?.close().catch(() => undefined);
    }
  };
  for (let i = 0; i < boxes.length; i += 5) await Promise.all(boxes.slice(i, i + 5).map(one));
  return result;
}

// ── Sending ───────────────────────────────────────────────────

const smtp = (a: MailAccount) => nodemailer.createTransport({
  host: a.smtpHost,
  port: a.smtpPort,
  secure: a.smtpPort === 465,
  requireTLS: a.smtpPort !== 465 && !isLoopback(a.smtpHost),
  auth: a.accessToken ? { type: 'OAuth2', user: a.username, accessToken: a.accessToken } : { user: a.username, pass: a.password },
  connectionTimeout: 15_000,
  greetingTimeout: 15_000,
  socketTimeout: 60_000,
});

/** Log in to both servers without sending or reading anything. */
export async function verifyAccount(a: MailAccount): Promise<void> {
  await (await openImap(a)).close();
  await smtp(a).verify();
}

export interface OutgoingMail { to: string; subject: string; html: string; text: string; references?: string[] }

/** Send from the user's own account. Returns the Message-ID used for threading. */
export async function sendFromAccount(a: MailAccount, m: OutgoingMail): Promise<string> {
  const messageId = `<${randomUUID()}@${a.email.split('@')[1] ?? 'veska.local'}>`;
  const mail = {
    from: { name: a.displayName ?? '', address: a.email },
    to: m.to,
    subject: m.subject,
    messageId,
    headers: { [VESKA_HEADER]: messageId.slice(1, 37) },
    ...(m.references?.length ? { inReplyTo: m.references[m.references.length - 1]!, references: m.references } : {}),
  };
  if (a.graphToken) {
    // Graph takes the finished message and files it under Sent by itself.
    const built = await nodemailer.createTransport({ streamTransport: true, buffer: true }).sendMail({ ...mail, text: m.text, html: m.html });
    const res = await fetch('https://graph.microsoft.com/v1.0/me/sendMail', {
      method: 'POST', headers: { Authorization: `Bearer ${a.graphToken}`, 'Content-Type': 'text/plain' },
      body: (built.message as Buffer).toString('base64'), signal: AbortSignal.timeout(30_000),
    });
    if (!res.ok) throw new Error(res.status === 401 || res.status === 403 ? 'Microsoft refused to send from this account. Sign in again.' : `Microsoft answered with status ${res.status}`);
    return messageId;
  }
  await smtp(a).sendMail({ ...mail, text: m.text, html: m.html });
  // Gmail files sent mail by itself; other servers need a copy. It is plain text, so opening it never counts as a customer open.
  if (!/\.gmail\.com$/.test(a.smtpHost)) await saveToSent(a, { ...mail, text: m.text }).catch(() => undefined);
  return messageId;
}

async function saveToSent(a: MailAccount, mail: Row): Promise<void> {
  const built = await nodemailer.createTransport({ streamTransport: true, buffer: true }).sendMail(mail);
  const client = new ImapFlow({
    host: a.imapHost, port: a.imapPort, secure: a.imapPort === 993,
    ...(a.imapPort === 993 || isLoopback(a.imapHost) ? {} : { doSTARTTLS: true }),
    auth: imapAuth(a), logger: false, connectionTimeout: 10_000, greetingTimeout: 10_000, socketTimeout: 20_000,
  });
  client.on('error', () => undefined);
  await client.connect();
  try {
    const all = await client.list();
    const sent = all.find((f) => f.specialUse === '\\Sent') ?? all.find((f) => /(^|[./])sent( items| mail| messages)?$/i.test(f.path));
    if (sent) await client.append(sent.path, built.message as Buffer, ['\\Seen']);
  } finally {
    await client.logout().catch(() => client.close());
  }
}
