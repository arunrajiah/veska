/**
 * Runs plugins. The database notes changes to records in "pluginEvents" (migration 0041); every
 * few seconds they become rows in "pluginRuns", one per plugin that listens, and are retried
 * until they work. Webhooks from other services become runs the same way.
 */
import { randomBytes, randomUUID } from 'node:crypto';
import { sql, type SQL } from 'drizzle-orm';
import { PluginRuntime, type PluginRunContext } from '@veska/core';
import { PluginManifestSchema, type EntityQuery, type PluginManifest } from '@veska/sdk';
import { BUNDLED } from '../plugins/bundled.generated.js';
import { sharedAuditService, sharedDb, sharedQueueService } from '../shared.js';
import { apiPublicUrl } from './channels.js';
import { MAX_ATTEMPTS, allows, eventNames, hostAllowed, readState, retryDelay, signState } from './plugin-rules.js';
import { safeFetch } from './safe-fetch.js';
import { decryptSecret, encryptSecret } from './secrets.js';

type Row = Record<string, unknown>;
type Db = Pick<typeof sharedDb, 'execute'>;
const rowsOf = (r: unknown): Row[] => (r as { rows?: Row[] }).rows ?? (r as Row[]) ?? [];
const json = (v: unknown) => JSON.stringify(v ?? null);
const enqueue = sharedQueueService.enqueue.bind(sharedQueueService) as (n: string, p: Row, o?: Row) => Promise<string>;
const runtime = new PluginRuntime({ timeoutMs: 60_000 });

/** An error whose text is meant for the person using the page. */
export class PluginError extends Error {
  constructor(message: string, readonly status: 400 | 403 | 404 | 409 | 502 = 400) { super(message); }
}

export interface Bundle { manifest: PluginManifest; code: string }
export const OFFICIAL: ReadonlyMap<string, Bundle> = new Map(BUNDLED.map((b) => {
  const manifest = PluginManifestSchema.parse(b.manifest);
  return [manifest.id, { manifest, code: b.code }];
}));

/** Other plugins run on this server with its trust, so whoever runs the server has to allow them. */
export const customAllowed = () => process.env['ALLOW_CUSTOM_PLUGINS'] === 'true';

export interface Install extends Bundle {
  tenantId: string;
  pluginId: string;
  enabled: boolean;
  config: Record<string, string>;
  secrets: Record<string, string>;
  hookKey: string;
}

function toInstall(row: Row): Install | null {
  const pluginId = String(row['pluginId']);
  const official = OFFICIAL.get(pluginId);
  if (!official && !(customAllowed() && row['manifest'] && row['code'])) return null;
  const bundle = official ?? { manifest: PluginManifestSchema.parse(row['manifest']), code: String(row['code']) };
  let secrets: Record<string, string> = {};
  try {
    if (row['secrets']) secrets = JSON.parse(decryptSecret(String(row['secrets']))) as Record<string, string>;
  } catch { /* Saved with another key: the plugin shows as not set up. */ }
  return {
    ...bundle, tenantId: String(row['tenantId']), pluginId, enabled: row['enabled'] === true,
    config: (row['config'] ?? {}) as Record<string, string>, secrets, hookKey: String(row['hookKey']),
  };
}

export async function getInstall(tenantId: string, pluginId: string): Promise<Install | null> {
  const [row] = rowsOf(await sharedDb.execute(sql`SELECT * FROM "pluginInstalls" WHERE "tenantId"::text = ${tenantId} AND "pluginId" = ${pluginId}`));
  return row ? toInstall(row) : null;
}

export async function installByHookKey(key: string): Promise<Install | null> {
  const [row] = rowsOf(await sharedDb.execute(sql`SELECT * FROM "pluginInstalls" WHERE "hookKey" = ${key} AND enabled`));
  return row ? toInstall(row) : null;
}

const mustInstall = async (tenantId: string, pluginId: string): Promise<Install> => {
  const found = await getInstall(tenantId, pluginId);
  if (!found) throw new PluginError('This plugin is not installed', 404);
  return found;
};

/** Settings the person fills in. Plugins with sign-in need an app registered with the other service. */
export function fieldsOf(m: PluginManifest): PluginManifest['config'] {
  if (!m.oauth) return m.config;
  return [
    { key: 'clientId', label: 'Client ID', type: 'text', required: true },
    { key: 'clientSecret', label: 'Client secret', type: 'secret', required: true },
    ...m.config,
  ];
}

const missingOf = (i: Install) => fieldsOf(i.manifest).filter((f) => f.required && !(f.type === 'secret' ? i.secrets : i.config)[f.key]).map((f) => f.label);
const connectedOf = (i: Install) => !i.manifest.oauth || !!i.secrets['refreshToken'] || !!i.secrets['accessToken'];

/** What the settings page shows. Secrets are only ever reported as set or not. */
export function describe(bundle: Bundle, install: Install | null) {
  const m = bundle.manifest;
  const missing = install ? missingOf(install) : [];
  return {
    id: m.id, name: m.name, version: m.version, description: m.description, official: OFFICIAL.has(m.id),
    fields: fieldsOf(m), usesSignIn: !!m.oauth, networkWhitelist: m.networkWhitelist,
    installed: !!install,
    ...(install ? {
      enabled: install.enabled,
      config: install.config,
      secretsSet: Object.keys(install.secrets),
      missing,
      connected: connectedOf(install),
      ready: install.enabled && !missing.length && connectedOf(install),
      webhookUrl: m.inbound ? `${apiPublicUrl()}/hooks/plugins/${install.hookKey}` : null,
      webhookEvents: m.inbound ? Object.keys(m.inbound.events) : [],
    } : {}),
  };
}

export async function listPlugins(tenantId: string) {
  const rows = rowsOf(await sharedDb.execute(sql`SELECT * FROM "pluginInstalls" WHERE "tenantId"::text = ${tenantId} ORDER BY "createdAt"`));
  const installs = rows.map(toInstall).filter((i): i is Install => !!i);
  const byId = new Map(installs.map((i) => [i.pluginId, i]));
  return [
    ...[...OFFICIAL.values()].map((b) => describe(b, byId.get(b.manifest.id) ?? null)),
    ...installs.filter((i) => !OFFICIAL.has(i.pluginId)).map((i) => describe(i, i)),
  ];
}

export async function installPlugin(tenantId: string, userId: string, pluginId: string, custom?: Bundle): Promise<Install> {
  const bundle = OFFICIAL.get(pluginId) ?? custom;
  if (!bundle) throw new PluginError('There is no plugin with this name', 404);
  const own = OFFICIAL.has(pluginId) ? null : bundle;
  const defaults = Object.fromEntries(bundle.manifest.config.flatMap((f) => (f.default && f.type !== 'secret' ? [[f.key, f.default]] : [])));
  await sharedDb.execute(sql`
    INSERT INTO "pluginInstalls" ("tenantId", "pluginId", version, config, "hookKey", events, manifest, code, "installedBy")
    VALUES (${tenantId}::uuid, ${pluginId}, ${bundle.manifest.version}, ${json(defaults)}::jsonb, ${randomBytes(24).toString('hex')},
      ${eventArray(bundle.manifest)}, ${own ? json(own.manifest) : null}::jsonb, ${own?.code ?? null}, ${userId}::uuid)
    ON CONFLICT ("tenantId", "pluginId") DO UPDATE SET version = EXCLUDED.version, events = EXCLUDED.events,
      manifest = EXCLUDED.manifest, code = EXCLUDED.code, "updatedAt" = now()
  `);
  return mustInstall(tenantId, pluginId);
}

const eventArray = (m: PluginManifest): SQL => {
  const names = Object.keys(m.events);
  return names.length ? sql`ARRAY[${sql.join(names.map((n) => sql`${n}`), sql`, `)}]::text[]` : sql`'{}'::text[]`;
};

/** A newer Veska may bundle plugins that listen for more. */
export async function refreshOfficial(): Promise<void> {
  for (const { manifest } of OFFICIAL.values()) {
    await sharedDb.execute(sql`
      UPDATE "pluginInstalls" SET version = ${manifest.version}, events = ${eventArray(manifest)}, "updatedAt" = now()
      WHERE "pluginId" = ${manifest.id} AND version <> ${manifest.version}
    `);
  }
}

export async function uninstallPlugin(tenantId: string, pluginId: string): Promise<boolean> {
  const gone = rowsOf(await sharedDb.execute(sql`DELETE FROM "pluginInstalls" WHERE "tenantId"::text = ${tenantId} AND "pluginId" = ${pluginId} RETURNING "pluginId"`));
  return gone.length > 0;
}

async function saveValues(i: Install, config: Record<string, string>, secrets: Record<string, string>): Promise<void> {
  await sharedDb.execute(sql`
    UPDATE "pluginInstalls" SET config = ${json(config)}::jsonb, secrets = ${encryptSecret(JSON.stringify(secrets))}, "updatedAt" = now()
    WHERE "tenantId"::text = ${i.tenantId} AND "pluginId" = ${i.pluginId}
  `);
  i.config = config;
  i.secrets = secrets;
}

/** Empty text clears a setting. Secrets that are left out keep their value. */
export async function saveSettings(tenantId: string, pluginId: string, values: Record<string, string>, enabled?: boolean): Promise<Install> {
  const i = await mustInstall(tenantId, pluginId);
  const config = { ...i.config };
  const secrets = { ...i.secrets };
  for (const [key, raw] of Object.entries(values)) {
    const field = fieldsOf(i.manifest).find((f) => f.key === key);
    if (!field) throw new PluginError(`${i.manifest.name} has no setting "${key}"`);
    const value = raw.trim();
    if (field.type === 'select' && value && !field.options?.some((o) => o.value === value)) throw new PluginError(`Choose one of the options for ${field.label}`);
    const into = field.type === 'secret' ? secrets : config;
    if (value) into[key] = value; else delete into[key];
  }
  // Tokens belong to the app they were issued to.
  if (config['clientId'] !== i.config['clientId'] || secrets['clientSecret'] !== i.secrets['clientSecret']) forgetTokens(secrets);
  await saveValues(i, config, secrets);
  if (enabled !== undefined) {
    await sharedDb.execute(sql`UPDATE "pluginInstalls" SET enabled = ${enabled} WHERE "tenantId"::text = ${tenantId} AND "pluginId" = ${pluginId}`);
  }
  return mustInstall(tenantId, pluginId);
}

const forgetTokens = (s: Record<string, string>) => { delete s['accessToken']; delete s['refreshToken']; delete s['expiresAt']; };

export async function disconnect(tenantId: string, pluginId: string): Promise<Install> {
  const i = await mustInstall(tenantId, pluginId);
  const secrets = { ...i.secrets };
  forgetTokens(secrets);
  await saveValues(i, i.config, secrets);
  return i;
}

// ── Sign-in with the other service ────────────────────────────

const stateSecret = () => {
  const s = process.env['MAGIC_LINK_SECRET'];
  if (!s) throw new PluginError('Set MAGIC_LINK_SECRET first');
  return s;
};
export const redirectUri = () => `${(process.env['ADMIN_BASE_URL'] ?? process.env['ADMIN_URL'] ?? 'http://localhost:3000').replace(/\/+$/, '')}/oauth/callback`;

export async function signInUrl(tenantId: string, userId: string, pluginId: string): Promise<string> {
  const i = await mustInstall(tenantId, pluginId);
  const o = i.manifest.oauth;
  if (!o) throw new PluginError('This plugin has no sign-in');
  const missing = missingOf(i);
  if (missing.length) throw new PluginError(`Fill in ${missing.join(' and ')} first`);
  const url = new URL(o.authorizeUrl);
  const params = {
    ...o.authorizeParams, response_type: 'code', client_id: i.config['clientId']!, redirect_uri: redirectUri(), scope: o.scopes.join(' '),
    state: signState({ tenantId, userId, pluginId, expires: Date.now() + 15 * 60_000 }, stateSecret()),
  };
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  return url.toString();
}

async function requestTokens(i: Install, body: Record<string, string>): Promise<Record<string, string>> {
  const o = i.manifest.oauth!;
  const id = i.config['clientId'] ?? '';
  const secret = i.secrets['clientSecret'] ?? '';
  const res = await safeFetch(o.tokenUrl, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json',
      ...(o.clientAuth === 'basic' ? { Authorization: `Basic ${Buffer.from(`${id}:${secret}`).toString('base64')}` } : {}),
    },
    body: new URLSearchParams({ ...body, ...(o.clientAuth === 'body' ? { client_id: id, client_secret: secret } : {}) }).toString(),
  });
  const text = await res.text();
  let data: Row = {};
  try { data = JSON.parse(text) as Row; } catch { /* reported below */ }
  if (!res.ok || typeof data['access_token'] !== 'string') {
    throw new PluginError(`${i.manifest.name} refused the sign-in: ${String(data['error_description'] ?? data['error'] ?? `status ${res.status}`)}`, 502);
  }
  return {
    accessToken: data['access_token'],
    // Some services only send this the first time, others replace it on every use.
    ...(typeof data['refresh_token'] === 'string' ? { refreshToken: data['refresh_token'] } : {}),
    expiresAt: String(Date.now() + Number(data['expires_in'] ?? 3600) * 1000),
  };
}

/** The state is signed for one person, so nobody can be tricked into connecting someone else's account. */
export async function finishSignIn(tenantId: string, userId: string, query: Record<string, string>): Promise<Install> {
  const state = readState(query['state'] ?? '', stateSecret());
  if (!state || state.tenantId !== tenantId || state.userId !== userId) throw new PluginError('This sign-in link has expired. Start again from the plugin page.', 403);
  const i = await mustInstall(tenantId, state.pluginId);
  if (!i.manifest.oauth || !query['code']) throw new PluginError('The sign-in was cancelled');
  const tokens = await requestTokens(i, { grant_type: 'authorization_code', code: query['code'], redirect_uri: redirectUri() });
  const extra = Object.fromEntries(i.manifest.oauth.callbackParams.flatMap((k) => (query[k] ? [[k, query[k]]] : [])));
  await saveValues(i, { ...i.config, ...extra }, { ...i.secrets, ...tokens });
  if (i.manifest.onConnect) {
    const r = await runtime.run({ pluginCode: i.code, functionName: i.manifest.onConnect, input: {}, context: contextFor(i) });
    if (!r.success) {
      await disconnect(tenantId, i.pluginId);
      throw new PluginError(r.error ?? 'The sign-in did not work', 502);
    }
    const kept = Object.entries((r.result ?? {}) as Row).filter((e): e is [string, string] => typeof e[1] === 'string');
    await saveValues(i, { ...i.config, ...Object.fromEntries(kept) }, i.secrets);
  }
  return i;
}

/** Locks the row while refreshing: services that replace the refresh token break when it is used twice. */
async function freshTokens(i: Install): Promise<void> {
  if (!i.manifest.oauth) return;
  const good = (s: Record<string, string>) => !!s['accessToken'] && Number(s['expiresAt'] ?? 0) > Date.now() + 120_000;
  if (good(i.secrets)) return;
  await sharedDb.transaction(async (tx) => {
    const [row] = rowsOf(await tx.execute(sql`SELECT * FROM "pluginInstalls" WHERE "tenantId"::text = ${i.tenantId} AND "pluginId" = ${i.pluginId} FOR UPDATE`));
    const now = row ? toInstall(row) : null;
    if (!now) throw new Error('This plugin is not installed');
    if (!good(now.secrets)) {
      if (!now.secrets['refreshToken']) throw new Error(`${i.manifest.name} is not connected. Sign in again.`);
      const secrets = { ...now.secrets, ...(await requestTokens(now, { grant_type: 'refresh_token', refresh_token: now.secrets['refreshToken'] })) };
      await tx.execute(sql`
        UPDATE "pluginInstalls" SET secrets = ${encryptSecret(JSON.stringify(secrets))}, "updatedAt" = now()
        WHERE "tenantId"::text = ${i.tenantId} AND "pluginId" = ${i.pluginId}
      `);
      now.secrets = secrets;
    }
    i.secrets = now.secrets;
  });
}

// ── What a plugin can reach ───────────────────────────────────

/** Record types with their own table, and the columns a plugin may use. */
const TABLES: Record<string, { table: string; fields: string[] }> = {
  Contact: { table: 'crmContacts', fields: ['name', 'email', 'phone', 'company', 'title', 'notes', 'source', 'country', 'region'] },
  Deal: { table: 'crmDeals', fields: ['title', 'value', 'currency', 'contactId', 'expectedCloseDate', 'status', 'notes'] },
};

/** Writes carry the plugin's name, so it is not told about its own work. */
async function asPlugin<T>(i: Install, fn: (tx: Db) => Promise<T>): Promise<T> {
  return sharedDb.transaction(async (tx) => {
    await tx.execute(sql`SELECT set_config('app.tenant_id', ${i.tenantId}, true), set_config('veska.plugin', ${i.pluginId}, true)`);
    return fn(tx as unknown as Db);
  });
}

function contextFor(i: Install): PluginRunContext {
  const { tenantId, pluginId, manifest } = i;
  const need = (capability: string) => {
    if (!allows(manifest, capability)) throw new Error(`This plugin did not ask for "${capability}"`);
  };
  const entity = (type: unknown, action: string): string => {
    const name = String(type);
    if (!manifest.entities.includes(name)) throw new Error(`This plugin does not work with ${name} records`);
    need(`${name.toLowerCase()}.${action}`);
    return name;
  };
  const known = (type: string, data: Row) => {
    const t = TABLES[type];
    const bad = t && Object.keys(data).find((k) => !t.fields.includes(k));
    if (bad) throw new Error(`${type} has no field "${bad}"`);
    return t;
  };

  const find = async (type: string, filters: Row, limit: number, offset: number) => {
    const t = TABLES[type];
    if (t) {
      const { id, ...rest } = filters;
      known(type, rest);
      const where = Object.entries(rest).map(([k, v]) => (k === 'email'
        ? sql`AND lower(email) = lower(${String(v)})` : sql`AND ${sql.identifier(k)}::text = ${String(v)}`));
      return rowsOf(await sharedDb.execute(sql`
        SELECT id::text AS id, to_jsonb(r) - 'id' - 'tenantId' AS data FROM ${sql.identifier(t.table)} r
        WHERE "tenantId" = ${tenantId} ${id === undefined ? sql`` : sql`AND id::text = ${String(id)}`} ${sql.join(where, sql` `)}
        ORDER BY "createdAt" LIMIT ${limit} OFFSET ${offset}
      `));
    }
    const { id, ...rest } = filters;
    const where = Object.entries(rest).map(([k, v]) => sql`AND data->>${k}::text = ${String(v)}`);
    return rowsOf(await sharedDb.execute(sql`
      SELECT id::text AS id, data FROM "entityRecords"
      WHERE "tenantId"::text = ${tenantId} AND "entityType" = ${type} AND "deletedAt" IS NULL
        ${id === undefined ? sql`` : sql`AND id::text = ${String(id)}`} ${sql.join(where, sql` `)}
      ORDER BY "createdAt" LIMIT ${limit} OFFSET ${offset}
    `));
  };

  const { clientSecret: _app, refreshToken: _refresh, expiresAt: _expiry, ...secrets } = i.secrets;
  return {
    tenantId, pluginId,
    config: { ...i.config, ...secrets },
    sdkHandlers: {
      'entities.find': async ([q]) => {
        const query = (q ?? {}) as EntityQuery;
        return find(entity(query.entityType, 'read'), query.filters ?? {}, Math.min(Math.max(1, Number(query.limit ?? 50)), 500), Math.max(0, Number(query.offset ?? 0)));
      },
      'entities.findOne': async ([type, id]) => (await find(entity(type, 'read'), { id }, 1, 0))[0] ?? null,
      'entities.create': async ([m]) => {
        const { entityType, data } = (m ?? {}) as { entityType: string; data: Row };
        const type = entity(entityType, 'create');
        const t = known(type, data);
        return asPlugin(i, async (tx) => {
          const id = randomUUID();
          if (t) {
            const keys = Object.keys(data);
            await tx.execute(sql`
              INSERT INTO ${sql.identifier(t.table)} (id, "tenantId", ${sql.join(keys.map((k) => sql.identifier(k)), sql`, `)})
              SELECT ${id}, ${tenantId}, ${sql.join(keys.map((k) => sql`r.${sql.identifier(k)}`), sql`, `)}
              FROM jsonb_populate_record(NULL::${sql.identifier(t.table)}, ${json(data)}::jsonb) r
            `);
          } else {
            await tx.execute(sql`INSERT INTO "entityRecords" (id, "tenantId", "entityType", data) VALUES (${id}::uuid, ${tenantId}::uuid, ${type}, ${json(data)}::jsonb)`);
          }
          return { id };
        });
      },
      'entities.update': async ([type, id, data]) => {
        const name = entity(type, 'update');
        const values = (data ?? {}) as Row;
        const t = known(name, values);
        const keys = Object.keys(values);
        if (!keys.length) return null;
        const done = await asPlugin(i, async (tx) => rowsOf(t
          ? await tx.execute(sql`
              UPDATE ${sql.identifier(t.table)} t SET ${sql.join(keys.map((k) => sql`${sql.identifier(k)} = r.${sql.identifier(k)}`), sql`, `)}, "updatedAt" = now()
              FROM jsonb_populate_record(NULL::${sql.identifier(t.table)}, ${json(values)}::jsonb) r
              WHERE t.id = ${String(id)} AND t."tenantId" = ${tenantId} RETURNING t.id`)
          : await tx.execute(sql`
              UPDATE "entityRecords" SET data = data || ${json(values)}::jsonb, "updatedAt" = now()
              WHERE id::text = ${String(id)} AND "tenantId"::text = ${tenantId} AND "entityType" = ${name} AND "deletedAt" IS NULL RETURNING id`)));
        if (!done.length) throw new Error(`${name} ${String(id)} does not exist`);
        return null;
      },
      'entities.delete': async ([type, id]) => {
        const name = entity(type, 'delete');
        if (TABLES[name]) throw new Error(`Plugins cannot delete a ${name}`);
        await asPlugin(i, (tx) => tx.execute(sql`
          UPDATE "entityRecords" SET "deletedAt" = now(), "updatedAt" = now()
          WHERE id::text = ${String(id)} AND "tenantId"::text = ${tenantId} AND "entityType" = ${name}`));
        return null;
      },
      'storage.get': async ([key]) => rowsOf(await sharedDb.execute(sql`
        SELECT value FROM "pluginStorage" WHERE "tenantId"::text = ${tenantId} AND "pluginId" = ${pluginId} AND key = ${String(key)}`))[0]?.['value'] ?? null,
      'storage.set': async ([key, value]) => {
        const text = json(value);
        if (text.length > 100_000 || String(key).length > 200) throw new Error('This value is too large to store');
        await sharedDb.execute(sql`
          INSERT INTO "pluginStorage" ("tenantId", "pluginId", key, value) VALUES (${tenantId}::uuid, ${pluginId}, ${String(key)}, ${text}::jsonb)
          ON CONFLICT ("tenantId", "pluginId", key) DO UPDATE SET value = EXCLUDED.value, "updatedAt" = now()`);
        return null;
      },
      'workflows.trigger': async ([name, context]) => {
        need('workflow.trigger');
        await enqueue('workflow.trigger', { tenantId, workflowName: String(name), context: (context ?? {}) as Row });
        return null;
      },
      'channels.send': async ([m]) => {
        need('channel.send');
        const msg = m as { channelName: string; recipientChannelId: string; text: string };
        await enqueue('channel.send_message', { tenantId, channelName: msg.channelName, recipientChannelId: msg.recipientChannelId, message: { text: msg.text } });
        return null;
      },
      'audit.log': async ([action, details]) => {
        await sharedAuditService.log({ tenantId, actorType: 'plugin', action: String(action), metadata: { pluginId, ...((details ?? {}) as Row) } });
        return null;
      },
      'http.fetch': async ([url, init]) => {
        if (!hostAllowed(manifest, String(url))) throw new Error(`This plugin may not call ${String(url).slice(0, 100)}`);
        const { method, headers, body } = (init ?? {}) as { method?: string; headers?: Record<string, string>; body?: string };
        const res = await safeFetch(String(url), { method: method ?? 'GET', ...(headers ? { headers } : {}), ...(body === undefined ? {} : { body }) });
        const text = await res.text();
        if (text.length > 5_000_000) throw new Error('The answer is too large');
        return { status: res.status, headers: Object.fromEntries(res.headers), body: text };
      },
    },
  };
}

// ── Runs ──────────────────────────────────────────────────────

async function addRun(db: Db, r: { tenantId: string; pluginId: string; functionName: string; trigger: string; input: Row; dedupeKey: string | null }): Promise<string | null> {
  const [row] = rowsOf(await db.execute(sql`
    INSERT INTO "pluginRuns" ("tenantId", "pluginId", "functionName", trigger, input, "dedupeKey")
    VALUES (${r.tenantId}::uuid, ${r.pluginId}, ${r.functionName}, ${r.trigger}, ${json(r.input)}::jsonb, ${r.dedupeKey})
    ON CONFLICT ("tenantId", "pluginId", "dedupeKey") DO NOTHING RETURNING id
  `));
  return row ? String(row['id']) : null;
}

/** A verified webhook. Returns false when the plugin does not listen for this event. */
export async function queueInbound(i: Install, call: { event: string; id: string | undefined; payload: Row }): Promise<boolean> {
  const functionName = i.manifest.inbound?.events[call.event];
  if (!functionName) return false;
  await addRun(sharedDb, {
    tenantId: i.tenantId, pluginId: i.pluginId, functionName, trigger: call.event,
    input: { event: call.event, payload: call.payload }, dedupeKey: call.id ? `in:${call.id}` : null,
  });
  // The regular tick would find it too, only later.
  await enqueue('plugin.tick', {}).catch(() => undefined);
  return true;
}

async function spreadEvents(): Promise<void> {
  await sharedDb.transaction(async (tx) => {
    const events = rowsOf(await tx.execute(sql`
      DELETE FROM "pluginEvents" WHERE id IN (SELECT id FROM "pluginEvents" ORDER BY id LIMIT 200 FOR UPDATE SKIP LOCKED) RETURNING *
    `)).sort((a, b) => Number(a['id']) - Number(b['id']));
    if (!events.length) return;
    const installs = rowsOf(await tx.execute(sql`SELECT * FROM "pluginInstalls" WHERE enabled`)).map(toInstall).filter((x): x is Install => !!x);
    for (const e of events) {
      const record = e['record'] as Row;
      const changed = e['changed'] as string[];
      const names = eventNames(String(e['entityType']), String(e['type']), record, changed);
      for (const i of installs) {
        // Not set up yet: runs would only fail, so they start once the plugin is ready.
        if (i.tenantId !== e['tenantId'] || i.pluginId === e['source'] || missingOf(i).length || !connectedOf(i)) continue;
        const { id: _id, tenantId: _tenant, ...data } = record;
        for (const name of names) {
          const functionName = i.manifest.events[name];
          if (functionName) {
            await addRun(tx as unknown as Db, {
              tenantId: i.tenantId, pluginId: i.pluginId, functionName, trigger: name,
              input: { event: name, record: { id: String(e['recordId']), data }, changed }, dedupeKey: `ev:${String(e['id'])}:${name}`,
            });
          }
        }
      }
    }
  });
}

async function execute(run: Row): Promise<void> {
  const id = String(run['id']);
  const attempts = Number(run['attempts']);
  let result: unknown = null;
  let error: string | null = null;
  try {
    const i = await mustInstall(String(run['tenantId']), String(run['pluginId']));
    await freshTokens(i);
    const r = await runtime.run({ pluginCode: i.code, functionName: String(run['functionName']), input: run['input'] as Row, context: contextFor(i) });
    if (r.success) result = r.result; else error = r.error ?? 'Failed';
  } catch (err) {
    error = err instanceof Error ? err.message : String(err);
  }
  const status = error === null ? 'completed' : attempts >= MAX_ATTEMPTS ? 'failed' : 'pending';
  await sharedDb.execute(sql`
    UPDATE "pluginRuns" SET status = ${status}, error = ${error?.slice(0, 1000) ?? null}, result = ${json(result)}::jsonb,
      "runAt" = now() + make_interval(mins => ${status === 'pending' ? retryDelay(attempts) : 0}::int), "updatedAt" = now()
    WHERE id::text = ${id}
  `);
}

export async function pluginTick(): Promise<void> {
  await spreadEvents();
  // A run left behind by a restart is tried again.
  await sharedDb.execute(sql`UPDATE "pluginRuns" SET status = 'pending' WHERE status = 'running' AND "updatedAt" < now() - interval '10 minutes'`);
  // One run at a time per plugin and tenant, oldest first: a payment has to follow its invoice.
  for (let round = 0; round < 50; round++) {
    const due = rowsOf(await sharedDb.execute(sql`
      UPDATE "pluginRuns" SET status = 'running', attempts = attempts + 1, "updatedAt" = now() WHERE id IN (
        SELECT r.id FROM "pluginRuns" r
        WHERE r.status = 'pending' AND r."runAt" <= now()
          AND NOT EXISTS (SELECT 1 FROM "pluginRuns" o WHERE o."tenantId" = r."tenantId" AND o."pluginId" = r."pluginId"
            AND (o.status = 'running' OR (o.status = 'pending' AND o."runAt" <= now() AND (o."createdAt", o.id) < (r."createdAt", r.id))))
          AND EXISTS (SELECT 1 FROM "pluginInstalls" i WHERE i."tenantId" = r."tenantId" AND i."pluginId" = r."pluginId" AND i.enabled)
        LIMIT 5 FOR UPDATE SKIP LOCKED
      ) RETURNING *
    `));
    if (!due.length) break;
    await Promise.all(due.map(execute));
  }
}

export async function prunePluginRuns(): Promise<void> {
  await sharedDb.execute(sql`DELETE FROM "pluginRuns" WHERE status IN ('completed', 'failed') AND "updatedAt" < now() - interval '30 days'`);
}

export async function listRuns(tenantId: string, pluginId: string): Promise<Row[]> {
  return rowsOf(await sharedDb.execute(sql`
    SELECT id, trigger, status, attempts, error, result, "createdAt", "updatedAt", CASE WHEN status = 'pending' AND attempts > 0 THEN "runAt" END AS "nextTry"
    FROM "pluginRuns" WHERE "tenantId"::text = ${tenantId} AND "pluginId" = ${pluginId} ORDER BY "createdAt" DESC LIMIT 50
  `));
}

export async function retryRun(tenantId: string, runId: string): Promise<boolean> {
  const done = rowsOf(await sharedDb.execute(sql`
    UPDATE "pluginRuns" SET status = 'pending', attempts = 0, "runAt" = now(), "updatedAt" = now()
    WHERE id::text = ${runId} AND "tenantId"::text = ${tenantId} AND (status = 'failed' OR (status = 'pending' AND attempts > 0)) RETURNING id
  `));
  if (done.length) await enqueue('plugin.tick', {}).catch(() => undefined);
  return done.length > 0;
}
