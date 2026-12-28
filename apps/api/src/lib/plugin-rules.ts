/** The decisions the plugin host makes, kept free of the database so they can be tested. */
import { createHmac, timingSafeEqual } from 'node:crypto';
import type { PluginManifest } from '@veska/sdk';

/** Names a plugin can listen for when a record changes: created or updated, plus the status it just took. */
export function eventNames(entityType: string, type: string, record: Record<string, unknown>, changed: string[]): string[] {
  const names = [`${entityType}.${type}`];
  const status = record['status'];
  if (typeof status === 'string' && status && changed.includes('status')) names.push(`${entityType}.${status}`);
  return names;
}

/** "contact.read" is allowed by itself, by "contact.*" or by "*". */
export function allows(manifest: Pick<PluginManifest, 'capabilitiesRequired'>, capability: string): boolean {
  const [area] = capability.split('.');
  return manifest.capabilitiesRequired.some((c) => c === capability || c === `${area}.*` || c === '*');
}

/** Only https, and only hosts in the manifest. "*.example.com" covers subdomains, not example.com itself. */
export function hostAllowed(manifest: Pick<PluginManifest, 'networkWhitelist'>, rawUrl: string): boolean {
  let url: URL;
  try { url = new URL(rawUrl); } catch { return false; }
  if (url.protocol !== 'https:' || url.username || url.password || (url.port && url.port !== '443')) return false;
  const host = url.hostname.toLowerCase();
  return manifest.networkWhitelist.some((w) => (w.startsWith('*.') ? host.endsWith(w.slice(1).toLowerCase()) : host === w.toLowerCase()));
}

const same = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

export function verifyInbound(
  kind: 'stripe' | 'shopify', secret: string, header: (name: string) => string | undefined, body: string, now = Date.now(),
): boolean {
  if (!secret) return false;
  if (kind === 'shopify') {
    return same(header('x-shopify-hmac-sha256') ?? '', createHmac('sha256', secret).update(body, 'utf8').digest('base64'));
  }
  const parts = (header('stripe-signature') ?? '').split(',').map((p) => p.trim().split('='));
  const time = parts.find(([k]) => k === 't')?.[1];
  // Old signatures are refused, so a recorded request cannot be replayed later.
  if (!time || !(Math.abs(now / 1000 - Number(time)) <= 300)) return false;
  const expected = createHmac('sha256', secret).update(`${time}.${body}`, 'utf8').digest('hex');
  return parts.some(([k, v]) => k === 'v1' && same(v ?? '', expected));
}

export interface InboundCall { event: string; id: string | undefined; payload: Record<string, unknown> }

export function readInbound(kind: 'stripe' | 'shopify', header: (name: string) => string | undefined, body: string): InboundCall | null {
  let data: Record<string, unknown>;
  try { data = JSON.parse(body) as Record<string, unknown>; } catch { return null; }
  if (kind === 'shopify') {
    return { event: header('x-shopify-topic') ?? '', id: header('x-shopify-webhook-id'), payload: data };
  }
  const object = (data['data'] as { object?: Record<string, unknown> } | undefined)?.object;
  if (!object) return null;
  return { event: String(data['type'] ?? ''), id: data['id'] ? String(data['id']) : undefined, payload: object };
}

export const MAX_ATTEMPTS = 6;
/** Minutes to wait after a failed attempt: about seven hours in all, enough for a short outage. */
export const retryDelay = (attempts: number): number => [1, 5, 30, 120, 300][attempts - 1] ?? 300;

export interface SignInState { tenantId: string; userId: string; pluginId: string; expires: number }

export function signState(s: SignInState, secret: string): string {
  const body = Buffer.from(JSON.stringify(s)).toString('base64url');
  return `${body}.${createHmac('sha256', secret).update(`plugin-oauth:${body}`).digest('base64url')}`;
}

export function readState(raw: string, secret: string, now = Date.now()): SignInState | null {
  const [body, mac] = raw.split('.');
  if (!body || !mac || !same(mac, createHmac('sha256', secret).update(`plugin-oauth:${body}`).digest('base64url'))) return null;
  const s = JSON.parse(Buffer.from(body, 'base64url').toString()) as SignInState;
  return s.expires > now ? s : null;
}

/** Where Google, Microsoft and the plugins' services send people back to after signing in. */
export const redirectUri = () => `${(process.env['ADMIN_BASE_URL'] ?? process.env['ADMIN_URL'] ?? 'http://localhost:3000').replace(/\/+$/, '')}/oauth/callback`;
