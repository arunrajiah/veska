import { Hono } from 'hono';
import { sql } from 'drizzle-orm';
import { sharedDb } from '../shared.js';
import type { TenantContext } from '../middleware/tenant-context.js';
import type { SessionContext } from '../middleware/session.js';
import { createLinkCode } from '../lib/channel-inbox.js';
import {
  CREDENTIAL_FIELDS, apiPublicUrl, connectionFor, isChannel, newWebhookKey, registerTelegramWebhook,
  removeTelegramWebhook, sealCredentials, testCredentials, webhookUrl, type Credentials,
} from '../lib/channels.js';
import { startSlackSocket, stopSlackSocket } from '../lib/slack-socket.js';

type Row = Record<string, unknown>;
const rowsOf = (r: unknown): Row[] => (r as { rows?: Row[] }).rows ?? (r as Row[]) ?? [];
const reason = (err: unknown) => (err instanceof Error ? err.message : String(err));

export const channelsRouter = new Hono<{ Variables: TenantContext & SessionContext }>();

// Credentials are write-only: they are never sent back.
channelsRouter.get('/', async (c) => {
  const { tenantId } = c.get('tenantCtx');
  const rows = rowsOf(await sharedDb.execute(sql`
    SELECT id, "channelName", enabled, metadata, "webhookKey", "createdAt", "updatedAt" FROM "channelConfigs"
    WHERE "tenantId"::text = ${tenantId} ORDER BY "channelName"
  `));
  return c.json(rows.map(({ webhookKey, ...r }) => ({
    ...r,
    webhookUrl: webhookKey ? webhookUrl(String(webhookKey)) : null,
    needsReconnect: !webhookKey,
  })));
});

// ── Linking your own chat account (before /:channelName) ──────

channelsRouter.get('/links', async (c) => {
  const { tenantId } = c.get('tenantCtx');
  return c.json(rowsOf(await sharedDb.execute(sql`
    SELECT id, "channelName", "senderId", "createdAt" FROM "channelLinks"
    WHERE "tenantId"::text = ${tenantId} AND "userId"::text = ${c.get('userId')} ORDER BY "createdAt"
  `)));
});

channelsRouter.post('/links/code', async (c) =>
  c.json(await createLinkCode(c.get('tenantCtx').tenantId, c.get('userId')), 201));

channelsRouter.delete('/links/:id', async (c) => {
  const { tenantId } = c.get('tenantCtx');
  const gone = rowsOf(await sharedDb.execute(sql`
    DELETE FROM "channelLinks"
    WHERE id::text = ${c.req.param('id')} AND "tenantId"::text = ${tenantId} AND "userId"::text = ${c.get('userId')} RETURNING id
  `));
  return gone.length ? c.json({ success: true }) : c.json({ error: 'Not found' }, 404);
});

// ── Connecting ────────────────────────────────────────────────

channelsRouter.put('/:channelName', async (c) => {
  const channel = c.req.param('channelName');
  if (!isChannel(channel)) return c.json({ error: 'Unknown channel' }, 404);
  const { tenantId } = c.get('tenantCtx');
  const body = await c.req.json<{ credentials?: Credentials }>().catch(() => ({}) as { credentials?: Credentials });

  const credentials: Credentials = {};
  for (const field of CREDENTIAL_FIELDS[channel]) {
    const name = field.replace('?', '');
    const value = String(body.credentials?.[name] ?? '').trim();
    if (value) credentials[name] = value;
    else if (name === field) return c.json({ error: `${name} is required` }, 400);
  }
  let account: string;
  try {
    account = await testCredentials(channel, credentials);
  } catch (err) {
    return c.json({ error: `${channel} did not accept these details: ${reason(err)}` }, 400);
  }

  const row = rowsOf(await sharedDb.execute(sql`
    INSERT INTO "channelConfigs" ("tenantId", "channelName", enabled, "credentialsRef", metadata, "webhookKey")
    VALUES (${tenantId}::uuid, ${channel}, true, ${sealCredentials(credentials)}, ${JSON.stringify({ account })}::jsonb, ${newWebhookKey()})
    ON CONFLICT ("tenantId", "channelName") DO UPDATE SET
      enabled = true, "credentialsRef" = EXCLUDED."credentialsRef", metadata = EXCLUDED.metadata,
      "webhookKey" = COALESCE("channelConfigs"."webhookKey", EXCLUDED."webhookKey"), "updatedAt" = now()
    RETURNING "webhookKey"
  `))[0]!;

  let warning: string | null = null;
  const conn = (await connectionFor(tenantId, channel))!;
  try {
    if (channel === 'slack') await startSlackSocket(conn);
    if (channel === 'telegram') {
      if (apiPublicUrl().startsWith('https://')) await registerTelegramWebhook(conn);
      else warning = 'Telegram needs a public https address. Set API_PUBLIC_URL and connect again.';
    }
  } catch (err) {
    warning = `Saved, but messages cannot arrive yet: ${reason(err)}`;
  }
  return c.json({ channelName: channel, account, webhookUrl: webhookUrl(String(row['webhookKey'])), warning });
});

channelsRouter.delete('/:channelName', async (c) => {
  const channel = c.req.param('channelName');
  const { tenantId } = c.get('tenantCtx');
  const conn = await connectionFor(tenantId, channel);
  const gone = rowsOf(await sharedDb.execute(sql`
    DELETE FROM "channelConfigs" WHERE "tenantId"::text = ${tenantId} AND "channelName" = ${channel} RETURNING id
  `));
  if (!gone.length) return c.json({ error: 'Channel not connected' }, 404);
  if (channel === 'slack') await stopSlackSocket(tenantId).catch(() => undefined);
  if (channel === 'telegram' && conn) await removeTelegramWebhook(conn).catch(() => undefined);
  return c.json({ success: true });
});

// Asks the provider, rather than reporting whatever was saved.
channelsRouter.get('/:channelName/health', async (c) => {
  const channel = c.req.param('channelName');
  const conn = isChannel(channel) ? await connectionFor(c.get('tenantCtx').tenantId, channel) : null;
  if (!conn) return c.json({ error: 'Channel not connected' }, 404);
  try {
    return c.json({ channelName: channel, healthy: true, account: await testCredentials(conn.channel, conn.credentials) });
  } catch (err) {
    return c.json({ channelName: channel, healthy: false, error: reason(err) });
  }
});
