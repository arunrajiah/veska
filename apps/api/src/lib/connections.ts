/** Signing in with Google or Microsoft, for a person's own mailbox and calendar. */
import { createHmac, timingSafeEqual } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { sharedDb } from '../shared.js';
import { redirectUri } from './plugin-rules.js';
import { decryptSecret, encryptSecret } from './secrets.js';

type Row = Record<string, unknown>;
const rowsOf = (r: unknown): Row[] => ((r as { rows?: Row[] }).rows ?? (r as Row[])) ?? [];

export type Provider = 'google' | 'microsoft';
/** Microsoft hands out one token per service, Google one for everything. */
export type Service = 'imap' | 'graph' | 'google';
export class ConnectionError extends Error {}

const env = (k: string) => process.env[k]?.trim() || undefined;

function setup(provider: Provider) {
  if (provider === 'google') {
    return {
      name: 'Google', id: env('GOOGLE_CLIENT_ID'), secret: env('GOOGLE_CLIENT_SECRET'),
      authorizeUrl: 'https://accounts.google.com/o/oauth2/v2/auth', tokenUrl: 'https://oauth2.googleapis.com/token',
      // Google leaves out the refresh token unless it asks again, and keeps what was granted before.
      params: { access_type: 'offline', prompt: 'consent', include_granted_scopes: 'true' } as Record<string, string>,
    };
  }
  const base = `https://login.microsoftonline.com/${encodeURIComponent(env('MICROSOFT_TENANT') ?? 'common')}/oauth2/v2.0`;
  return {
    name: 'Microsoft', id: env('MICROSOFT_CLIENT_ID'), secret: env('MICROSOFT_CLIENT_SECRET'),
    authorizeUrl: `${base}/authorize`, tokenUrl: `${base}/token`, params: { prompt: 'select_account' } as Record<string, string>,
  };
}

const SCOPES: Record<Service, { mail: string[]; calendar: string[] }> = {
  google: {
    mail: ['https://mail.google.com/'],
    calendar: ['https://www.googleapis.com/auth/calendar.events', 'https://www.googleapis.com/auth/calendar.freebusy'],
  },
  imap: { mail: ['https://outlook.office.com/IMAP.AccessAsUser.All'], calendar: [] },
  // Sending goes through Graph because most Microsoft 365 companies have SMTP turned off.
  graph: { mail: ['https://graph.microsoft.com/Mail.Send'], calendar: ['https://graph.microsoft.com/Calendars.ReadWrite'] },
};

export interface Wants { mail: boolean; calendar: boolean }
const scopesFor = (s: Service, w: Wants) => [...(w.mail ? SCOPES[s].mail : []), ...(w.calendar ? SCOPES[s].calendar : [])];
const servicesOf = (p: Provider): Service[] => (p === 'google' ? ['google'] : ['imap', 'graph']);

export const providersReady = () => ({
  google: !!setup('google').id && !!setup('google').secret,
  microsoft: !!setup('microsoft').id && !!setup('microsoft').secret,
  redirectUri: redirectUri(),
});

// ── Signing in ────────────────────────────────────────────────

/** The return page reads this prefix to know that a sign-in belongs here and not to a plugin. */
const PREFIX = 'account.';
export interface State { tenantId: string; userId: string; provider: Provider; wants: Wants; expires: number }

const mac = (body: string) => {
  const secret = env('MAGIC_LINK_SECRET');
  if (!secret) throw new ConnectionError('Set MAGIC_LINK_SECRET first');
  return createHmac('sha256', secret).update(`account-oauth:${body}`).digest('base64url');
};

export function signConnectState(s: State): string {
  const body = Buffer.from(JSON.stringify(s)).toString('base64url');
  return `${PREFIX}${body}.${mac(body)}`;
}

export function readConnectState(raw: string, now = Date.now()): State | null {
  if (!raw.startsWith(PREFIX)) return null;
  const [body, given] = raw.slice(PREFIX.length).split('.');
  if (!body || !given) return null;
  const a = Buffer.from(given);
  const b = Buffer.from(mac(body));
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  const s = JSON.parse(Buffer.from(body, 'base64url').toString()) as State;
  return s.expires > now ? s : null;
}

export function signInAddress(tenantId: string, userId: string, provider: Provider, wants: Wants): string {
  const p = setup(provider);
  if (!p.id || !p.secret) throw new ConnectionError(`Sign-in with ${p.name} is not set up on this server`);
  const url = new URL(p.authorizeUrl);
  const scope = ['openid', 'email', ...(provider === 'microsoft' ? ['offline_access'] : []), ...servicesOf(provider).flatMap((s) => scopesFor(s, wants))];
  const params = {
    ...p.params, response_type: 'code', client_id: p.id, redirect_uri: redirectUri(), scope: scope.join(' '),
    state: signConnectState({ tenantId, userId, provider, wants, expires: Date.now() + 15 * 60_000 }),
  };
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  return url.toString();
}

interface Tokens { refresh: string; access: Partial<Record<Service, { token: string; expiresAt: number }>> }

async function requestToken(provider: Provider, body: Record<string, string>): Promise<Row> {
  const p = setup(provider);
  if (!p.id || !p.secret) throw new ConnectionError(`Sign-in with ${p.name} is not set up on this server`);
  let res: Response;
  try {
    res = await fetch(p.tokenUrl, {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
      body: new URLSearchParams({ ...body, client_id: p.id, client_secret: p.secret }).toString(), signal: AbortSignal.timeout(15_000),
    });
  } catch {
    throw new ConnectionError(`${p.name} could not be reached`);
  }
  const data = (await res.json().catch(() => ({}))) as Row;
  if (!res.ok || typeof data['access_token'] !== 'string') {
    if (data['error'] === 'invalid_grant') throw new ConnectionError(`${p.name} no longer accepts this sign-in. Sign in again.`);
    throw new ConnectionError(`${p.name} refused the sign-in: ${String(data['error_description'] ?? data['error'] ?? `status ${res.status}`).split(/[\r\n]/)[0]!.slice(0, 200)}`);
  }
  return data;
}

const accessOf = (d: Row) => ({ token: String(d['access_token']), expiresAt: Date.now() + Number(d['expires_in'] ?? 3600) * 1000 });

/** The address in the ID token. It came straight from the provider over TLS, so its signature adds nothing. */
export function emailIn(idToken: unknown): string | null {
  try {
    const c = JSON.parse(Buffer.from(String(idToken).split('.')[1] ?? '', 'base64url').toString()) as Row;
    const found = [c['email'], c['preferred_username'], c['upn']].find((v) => typeof v === 'string' && v.includes('@'));
    return found ? String(found).toLowerCase() : null;
  } catch {
    return null;
  }
}

export interface Connection { id: string; tenantId: string; ownerId: string; provider: Provider; email: string; mail: boolean; calendar: boolean; wants: Wants }

/** The state is signed for one person, so nobody can be tricked into connecting someone else's account. */
export async function finishConnection(tenantId: string, userId: string, query: { code?: string; state?: string }): Promise<Connection> {
  const s = readConnectState(query.state ?? '');
  if (!s || s.tenantId !== tenantId || s.userId !== userId) throw new ConnectionError('This sign-in link has expired. Start again.');
  if (!query.code) throw new ConnectionError('The sign-in was cancelled');
  const first = servicesOf(s.provider).find((x) => scopesFor(x, s.wants).length)!;
  const data = await requestToken(s.provider, {
    grant_type: 'authorization_code', code: query.code, redirect_uri: redirectUri(),
    ...(s.provider === 'microsoft' ? { scope: ['openid', 'email', 'offline_access', ...scopesFor(first, s.wants)].join(' ') } : {}),
  });
  const email = emailIn(data['id_token']);
  if (!email) throw new ConnectionError('The account has no email address');
  if (typeof data['refresh_token'] !== 'string') throw new ConnectionError('The sign-in gave no lasting access. Remove Veska from your account settings there and try again.');
  // Google lets people untick what they were asked for.
  if (s.provider === 'google' && typeof data['scope'] === 'string') {
    const given = data['scope'].split(' ');
    if (scopesFor('google', s.wants).some((x) => !given.includes(x))) throw new ConnectionError('Tick every box on the Google page, or Veska cannot read this account');
  }
  const tokens: Tokens = { refresh: data['refresh_token'], access: { [first]: accessOf(data) } };
  const row = rowsOf(await sharedDb.execute(sql`
    INSERT INTO "userConnections" ("tenantId", "ownerId", provider, email, mail, calendar, tokens)
    VALUES (${tenantId}, ${userId}, ${s.provider}, ${email}, ${s.wants.mail}, ${s.wants.calendar}, ${encryptSecret(JSON.stringify(tokens))})
    ON CONFLICT ("tenantId", "ownerId", provider, email) DO UPDATE SET mail = "userConnections".mail OR EXCLUDED.mail,
      calendar = "userConnections".calendar OR EXCLUDED.calendar, tokens = EXCLUDED.tokens, "updatedAt" = now()
    RETURNING *
  `))[0]!;
  return { ...(row as unknown as Connection), wants: s.wants };
}

/** A working access token. The row is locked while refreshing, because Microsoft replaces the refresh token. */
export async function accessToken(connectionId: string, service: Service): Promise<string> {
  const read = (r: Row) => JSON.parse(decryptSecret(String(r['tokens']))) as Tokens;
  const good = (t: Tokens) => { const a = t.access[service]; return a && a.expiresAt > Date.now() + 120_000 ? a.token : null; };
  const load = (lock: boolean) => sql`SELECT * FROM "userConnections" WHERE id = ${connectionId} ${lock ? sql`FOR UPDATE` : sql``}`;
  const row = rowsOf(await sharedDb.execute(load(false)))[0];
  if (!row) throw new ConnectionError('This account is no longer connected');
  const ready = good(read(row));
  if (ready) return ready;
  return sharedDb.transaction(async (tx) => {
    const now = rowsOf(await tx.execute(load(true)))[0];
    if (!now) throw new ConnectionError('This account is no longer connected');
    const tokens = read(now);
    const other = good(tokens);
    if (other) return other;
    const provider = now['provider'] as Provider;
    const scopes = scopesFor(service, { mail: !!now['mail'], calendar: !!now['calendar'] });
    const data = await requestToken(provider, {
      grant_type: 'refresh_token', refresh_token: tokens.refresh, ...(provider === 'microsoft' ? { scope: [...scopes, 'offline_access'].join(' ') } : {}),
    });
    const access = accessOf(data);
    const next: Tokens = { refresh: typeof data['refresh_token'] === 'string' ? data['refresh_token'] : tokens.refresh, access: { ...tokens.access, [service]: access } };
    await tx.execute(sql`UPDATE "userConnections" SET tokens = ${encryptSecret(JSON.stringify(next))}, "updatedAt" = now() WHERE id = ${connectionId}`);
    return access.token;
  });
}

/** Forgets the sign-in once neither a mailbox nor a calendar uses it. */
export async function dropIfUnused(connectionId: string | null | undefined): Promise<void> {
  if (!connectionId) return;
  await sharedDb.execute(sql`
    DELETE FROM "userConnections" u WHERE u.id = ${connectionId}
      AND NOT EXISTS (SELECT 1 FROM "crmMailboxes" m WHERE m."connectionId" = u.id) AND NOT EXISTS (SELECT 1 FROM "crmCalendars" k WHERE k."connectionId" = u.id)
  `);
}
