// Signing in with Google or Microsoft (/api/v1/connections). Everyone connects their own accounts.

import { Hono, type Context } from 'hono';
import { zValidator } from '@hono/zod-validator';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { sharedDb } from '../shared.js';
import type { TenantContext } from '../middleware/tenant-context.js';
import type { SessionContext } from '../middleware/session.js';
import { handleRouteError } from '../lib/api-error.js';
import { refreshCalendar } from '../lib/calendars.js';
import { ConnectionError, dropIfUnused, finishConnection, providersReady, signInAddress, type Connection } from '../lib/connections.js';
import { SIGN_IN_HOSTS, accountOf, mailError, openImap, syncDueMailboxes } from '../lib/mailbox.js';

type Vars = { Variables: TenantContext & Partial<SessionContext> };
type C = Context<Vars>;
type Row = Record<string, unknown>;
const rowsOf = (r: unknown): Row[] => ((r as { rows?: Row[] }).rows ?? (r as Row[])) ?? [];

export const connectionsRouter = new Hono<Vars>();
const me = (c: C) => c.get('session')?.userId ?? c.get('tenantCtx').identityId;

async function guarded(c: C, label: string, fn: () => Promise<Response>): Promise<Response> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof ConnectionError) return c.json({ error: err.message }, 409);
    return handleRouteError(c, err, label);
  }
}

connectionsRouter.get('/', (c) => c.json(providersReady()));

connectionsRouter.post('/start', zValidator('json', z.object({
  provider: z.enum(['google', 'microsoft']), mail: z.boolean().default(false), calendar: z.boolean().default(false),
}).refine((b) => b.mail || b.calendar, 'Choose mail or calendar')), (c) => guarded(c, 'POST /connections/start', async () => {
  const b = c.req.valid('json');
  return c.json({ url: signInAddress(c.get('tenantCtx').tenantId, me(c), b.provider, { mail: b.mail, calendar: b.calendar }) });
}));

/** Attaches the signed-in account as a mailbox. One mailbox belongs to one person. */
async function addMailbox(c: C, k: Connection): Promise<string | null> {
  const { tenantId } = c.get('tenantCtx');
  const host = SIGN_IN_HOSTS[k.provider];
  const taken = rowsOf(await sharedDb.execute(sql`SELECT "ownerId" FROM "crmMailboxes" WHERE "tenantId" = ${tenantId} AND lower(email) = ${k.email}`))[0];
  if (taken && taken['ownerId'] !== me(c)) return 'This mailbox is connected by another user';
  const box = { connectionId: k.id, email: k.email, username: k.email, ...host };
  try {
    await (await openImap(await accountOf(box))).close();
  } catch (err) {
    return `The mailbox could not be opened. ${mailError(err, true)}`;
  }
  // Signing in again replaces a password or an old sign-in, and keeps what was already read.
  const row = rowsOf(await sharedDb.execute(sql`
    INSERT INTO "crmMailboxes" ("tenantId", "ownerId", email, "imapHost", "imapPort", "smtpHost", "smtpPort", username, "connectionId")
    VALUES (${tenantId}, ${me(c)}, ${k.email}, ${host.imapHost}, ${host.imapPort}, ${host.smtpHost}, ${host.smtpPort}, ${k.email}, ${k.id})
    ON CONFLICT ("tenantId", lower(email)) DO UPDATE SET "connectionId" = EXCLUDED."connectionId", "passEncrypted" = NULL, username = EXCLUDED.username,
      "imapHost" = EXCLUDED."imapHost", "imapPort" = EXCLUDED."imapPort", "smtpHost" = EXCLUDED."smtpHost", "smtpPort" = EXCLUDED."smtpPort",
      active = true, failures = 0, "lastError" = NULL, "nextSyncAt" = now(), "updatedAt" = now()
    RETURNING id
  `))[0]!;
  void syncDueMailboxes({ mailboxId: String(row['id']) }).catch(() => undefined);
  return null;
}

async function addCalendar(c: C, k: Connection): Promise<string | null> {
  const { tenantId, identityId } = c.get('tenantCtx');
  const row = rowsOf(await sharedDb.execute(sql`
    INSERT INTO "crmCalendars" ("tenantId", "ownerId", name, "connectionId") VALUES (${tenantId}, ${identityId}, ${k.email}, ${k.id})
    ON CONFLICT ("connectionId") DO UPDATE SET name = EXCLUDED.name RETURNING *, ("readAt" IS NULL) AS fresh
  `))[0]!;
  await refreshCalendar({ ...row, provider: k.provider });
  const after = rowsOf(await sharedDb.execute(sql`SELECT "lastError" FROM "crmCalendars" WHERE id = ${String(row['id'])}`))[0];
  if (!after?.['lastError']) return null;
  // Never read: a calendar that blocks nothing would look connected.
  if (row['fresh']) await sharedDb.execute(sql`DELETE FROM "crmCalendars" WHERE id = ${String(row['id'])}`);
  return String(after['lastError']);
}

connectionsRouter.post('/finish', zValidator('json', z.object({ code: z.string().optional(), state: z.string().optional() })), (c) => guarded(c, 'POST /connections/finish', async () => {
  const k = await finishConnection(c.get('tenantCtx').tenantId, me(c), c.req.valid('json'));
  const problems = [k.wants.mail ? await addMailbox(c, k) : null, k.wants.calendar ? await addCalendar(c, k) : null].filter(Boolean);
  await dropIfUnused(k.id);
  if (problems.length) throw new ConnectionError(problems.join(' '));
  return c.json({ email: k.email, next: k.wants.mail ? '/dashboard/crm/mailbox' : '/dashboard/crm/scheduler' });
}));
