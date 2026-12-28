// Connected mailboxes and one-to-one email (/api/v1/crm-mailbox).
// A mailbox belongs to the signed-in user: nobody else can read its settings or send from it.

import { Hono, type Context } from 'hono';
import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { sharedDb } from '../shared.js';
import type { TenantContext } from '../middleware/tenant-context.js';
import type { SessionContext } from '../middleware/session.js';
import { handleRouteError } from '../lib/api-error.js';
import { encryptSecret } from '../lib/secrets.js';
import { emailHtml } from '../lib/sequences.js';
import { PROVIDERS, accountOf, logEmail, mailError, sendFromAccount, syncDueMailboxes, verifyAccount, type MailAccount } from '../lib/mailbox.js';
import { dropIfUnused } from '../lib/connections.js';
import { sendEmail } from '../workers/email-worker.js';

type Vars = { Variables: TenantContext & Partial<SessionContext> };
export const crmMailboxRouter = new Hono<Vars>();

type Row = Record<string, unknown>;
type C = Context<Vars>;
const rowsOf = (r: unknown): Row[] => ((r as { rows?: Row[] }).rows ?? (r as Row[])) ?? [];
const EMAIL_RE = /^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/;
const HOST_RE = /^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/i;

const wrap = (label: string, fn: (c: C) => Promise<Response>) => async (c: C) => {
  try {
    return await fn(c);
  } catch (err) {
    return handleRouteError(c, err, label);
  }
};

async function body(c: C): Promise<Row> {
  const b = await c.req.json<Row>().catch(() => null);
  return b && typeof b === 'object' ? b : {};
}
const text = (v: unknown) => (typeof v === 'string' ? v.trim() : '');

/** The signed-in user, from the session. The identity header is client-supplied, so it is only a fallback for tests. */
const me = (c: C) => c.get('session')?.userId ?? c.get('tenantCtx').identityId;

const PUBLIC = sql`id, "connectionId" IS NOT NULL AS "signedIn", email, "displayName", "imapHost", "imapPort", "smtpHost", "smtpPort", username, active, "lastSyncAt", "lastError", synced, "createdAt"`;

async function mine(c: C, id: string) {
  return rowsOf(await sharedDb.execute(sql`
    SELECT * FROM "crmMailboxes" WHERE id = ${id} AND "tenantId" = ${c.get('tenantCtx').tenantId} AND "ownerId" = ${me(c)}
  `))[0];
}

crmMailboxRouter.get('/providers', (c) => c.json(PROVIDERS));

crmMailboxRouter.get('/', wrap('GET /crm-mailbox', async (c) => c.json(rowsOf(await sharedDb.execute(sql`
  SELECT ${PUBLIC} FROM "crmMailboxes" WHERE "tenantId" = ${c.get('tenantCtx').tenantId} AND "ownerId" = ${me(c)} ORDER BY "createdAt"
`)))));

crmMailboxRouter.post('/', wrap('POST /crm-mailbox', async (c) => {
  const { tenantId } = c.get('tenantCtx');
  const b = await body(c);
  const email = text(b['email']).toLowerCase();
  const preset = PROVIDERS[text(b['provider']) as keyof typeof PROVIDERS] as (typeof PROVIDERS)[keyof typeof PROVIDERS] | undefined;
  const password = text(b['password']);
  const a: MailAccount = {
    email,
    displayName: text(b['displayName']) || null,
    imapHost: preset?.imapHost ?? text(b['imapHost']),
    imapPort: preset?.imapPort ?? Number(b['imapPort'] ?? 993),
    smtpHost: preset?.smtpHost ?? text(b['smtpHost']),
    smtpPort: preset?.smtpPort ?? Number(b['smtpPort'] ?? 465),
    username: text(b['username']) || email,
    // Google shows app passwords in groups of four; the spaces are not part of it.
    password: b['provider'] === 'gmail' ? password.replace(/\s+/g, '') : password,
  };
  if (!EMAIL_RE.test(email)) return c.json({ error: 'A valid email address is required' }, 400);
  if (!a.password) return c.json({ error: 'password is required' }, 400);
  if (!HOST_RE.test(a.imapHost) || !HOST_RE.test(a.smtpHost)) return c.json({ error: 'Choose a provider or enter the IMAP and SMTP hosts' }, 400);
  for (const p of [a.imapPort, a.smtpPort]) if (!Number.isInteger(p) || p < 1 || p > 65535) return c.json({ error: 'Ports must be between 1 and 65535' }, 400);

  const taken = rowsOf(await sharedDb.execute(sql`SELECT "ownerId" FROM "crmMailboxes" WHERE "tenantId" = ${tenantId} AND lower(email) = ${email}`))[0];
  if (taken) return c.json({ error: taken['ownerId'] === me(c) ? 'This mailbox is already connected. Remove it first to reconnect.' : 'This mailbox is connected by another user' }, 409);
  try {
    await verifyAccount(a);
  } catch (err) {
    return c.json({ error: mailError(err) }, 422);
  }
  const row = rowsOf(await sharedDb.execute(sql`
    INSERT INTO "crmMailboxes" ("tenantId", "ownerId", email, "displayName", "imapHost", "imapPort", "smtpHost", "smtpPort", username, "passEncrypted")
    VALUES (${tenantId}, ${me(c)}, ${email}, ${a.displayName ?? null}, ${a.imapHost}, ${a.imapPort}, ${a.smtpHost}, ${a.smtpPort}, ${a.username}, ${encryptSecret(a.password)})
    RETURNING ${PUBLIC}
  `))[0]!;
  void syncDueMailboxes({ mailboxId: String(row['id']) }).catch(() => undefined); // first sync in the background
  return c.json(row, 201);
}));

crmMailboxRouter.patch('/:id', wrap('PATCH /crm-mailbox/:id', async (c) => {
  const box = await mine(c, c.req.param('id')!);
  if (!box) return c.json({ error: 'Not found' }, 404);
  const b = await body(c);
  const password = text(b['password']);
  if (password && box['connectionId']) return c.json({ error: 'This mailbox uses a sign-in. Sign in again instead.' }, 409);
  if (password) {
    try {
      await verifyAccount(await accountOf({ ...box, passEncrypted: encryptSecret(password) }));
    } catch (err) {
      return c.json({ error: mailError(err) }, 422);
    }
  }
  const row = rowsOf(await sharedDb.execute(sql`
    UPDATE "crmMailboxes" SET
      active = COALESCE(${typeof b['active'] === 'boolean' ? b['active'] : null}::boolean, active),
      "displayName" = COALESCE(${text(b['displayName']) || null}, "displayName"),
      "passEncrypted" = COALESCE(${password ? encryptSecret(password) : null}, "passEncrypted"),
      failures = 0, "lastError" = NULL, "nextSyncAt" = now(), "updatedAt" = now()
    WHERE id = ${String(box['id'])} RETURNING ${PUBLIC}
  `))[0];
  return c.json(row);
}));

crmMailboxRouter.delete('/:id', wrap('DELETE /crm-mailbox/:id', async (c) => {
  const box = await mine(c, c.req.param('id')!);
  if (!box) return c.json({ error: 'Not found' }, 404);
  await sharedDb.execute(sql`DELETE FROM "crmMailboxes" WHERE id = ${String(box['id'])}`);
  await dropIfUnused(box['connectionId'] as string | null);
  return c.json({ ok: true });
}));

crmMailboxRouter.post('/:id/sync', wrap('POST /crm-mailbox/:id/sync', async (c) => {
  const box = await mine(c, c.req.param('id')!);
  if (!box) return c.json({ error: 'Not found' }, 404);
  if (!box['active']) return c.json({ error: 'Syncing is paused for this mailbox' }, 409);
  const r = await syncDueMailboxes({ mailboxId: String(box['id']) });
  const after = await mine(c, String(box['id']));
  return r.failed ? c.json({ error: String(after?.['lastError'] ?? 'Sync failed') }, 502) : c.json({ logged: r.logged });
}));

// Send a one-to-one email to a contact from the user's own mailbox, or the
// company SMTP account when they have not connected one.
crmMailboxRouter.post('/send', wrap('POST /crm-mailbox/send', async (c) => {
  const { tenantId } = c.get('tenantCtx');
  const b = await body(c);
  const subject = text(b['subject']).replace(/[\r\n]+/g, ' ').slice(0, 300);
  const message = text(b['body']);
  if (!subject || !message) return c.json({ error: 'subject and body are required' }, 400);
  if (message.length > 50_000) return c.json({ error: 'The message is too long' }, 400);

  const dealId = text(b['dealId']) || null;
  const deal = dealId
    ? rowsOf(await sharedDb.execute(sql`SELECT id, "contactId" FROM "crmDeals" WHERE id = ${dealId} AND "tenantId" = ${tenantId}`))[0]
    : undefined;
  if (dealId && !deal) return c.json({ error: 'Deal not found' }, 404);
  const contactId = text(b['contactId']) || (deal?.['contactId'] as string | null) || null;
  if (!contactId) return c.json({ error: dealId ? 'This deal has no contact to email' : 'contactId or dealId is required' }, 400);
  const contact = rowsOf(await sharedDb.execute(sql`
    SELECT id, email, "doNotContact" FROM "crmContacts" WHERE id = ${contactId} AND "tenantId" = ${tenantId}
  `))[0];
  if (!contact) return c.json({ error: 'Contact not found' }, 404);
  const to = String(contact['email'] ?? '').trim().toLowerCase();
  if (!EMAIL_RE.test(to)) return c.json({ error: 'This contact has no valid email address' }, 400);
  if (contact['doNotContact']) return c.json({ error: 'This contact asked not to be contacted' }, 409);

  // Continue the latest synced thread with this contact when asked to reply.
  let references: string[] = [];
  const replyTo = text(b['replyToActivityId']);
  if (replyTo) {
    const parent = rowsOf(await sharedDb.execute(sql`
      SELECT "messageId", metadata->'references' AS refs FROM "crmActivities"
      WHERE id = ${replyTo} AND "tenantId" = ${tenantId} AND "contactId" = ${contactId} AND "messageId" IS NOT NULL
    `))[0];
    if (!parent) return c.json({ error: 'The email you are replying to was not found' }, 404);
    references = [...((parent['refs'] as string[] | null) ?? []), String(parent['messageId'])];
  }

  const box = rowsOf(await sharedDb.execute(sql`
    SELECT * FROM "crmMailboxes" WHERE "tenantId" = ${tenantId} AND "ownerId" = ${me(c)} AND active ORDER BY "createdAt" LIMIT 1
  `))[0];
  const trackingId = randomUUID();
  const html = emailHtml(message, contactId, trackingId, { unsubscribe: false });
  let messageId: string;
  if (box) {
    try {
      messageId = await sendFromAccount(await accountOf(box, 'send'), { to, subject, text: message, html, references });
    } catch (err) {
      return c.json({ error: `Email not sent. ${mailError(err, !!box['connectionId'])}` }, 502);
    }
  } else {
    const delivery = await sendEmail(tenantId, to, subject, html, 'crm.direct_email');
    if (delivery === 'skipped') return c.json({ error: 'Connect your mailbox in CRM > Mailbox, or set up SMTP in Settings, to send email' }, 409);
    if (delivery === 'failed') return c.json({ error: 'Email not sent. Check SMTP settings and the email log.' }, 502);
    messageId = `<${trackingId}@veska.local>`;
  }
  const activityId = await logEmail({
    tenantId, ownerId: me(c), contactId, address: to, messageId, references, direction: 'outbound', subject, body: message.slice(0, 5000),
    date: new Date(), ...(dealId ? { dealId } : {}), metadata: { trackingId, opens: 0, clicks: 0, delivery: 'sent', ...(box ? { mailboxId: box['id'] } : {}) },
  });
  return c.json({ ok: true, activityId, from: box ? box['email'] : 'company SMTP' });
}));
