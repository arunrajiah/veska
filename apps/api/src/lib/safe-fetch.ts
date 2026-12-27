/** Calls to addresses that a user typed in. They must not reach this server's own network. */
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';

export function isPrivateAddress(ip: string): boolean {
  const v4 = ip.toLowerCase().replace(/^::ffff:/, '');
  if (isIP(v4) === 4) {
    const [a, b] = v4.split('.').map(Number) as [number, number];
    return a === 0 || a === 10 || a === 127 || a >= 224 || (a === 100 && b >= 64 && b <= 127)
      || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
  }
  return v4 === '::' || v4 === '::1' || /^f[cd]/.test(v4) || /^fe[89ab]/.test(v4) || v4.startsWith('::ffff:');
}

export async function safeFetch(rawUrl: string, init: RequestInit = {}): Promise<Response> {
  const url = new URL(rawUrl);
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new Error('Only http and https addresses can be called');
  // Self-hosted installs that do want to call their own network opt in explicitly.
  if (process.env['ALLOW_PRIVATE_WEBHOOKS'] !== 'true') {
    const host = url.hostname.replace(/^\[|\]$/g, '');
    const found = isIP(host) ? [{ address: host }] : await lookup(host, { all: true });
    if (found.some((f) => isPrivateAddress(f.address))) throw new Error('This address points to a private network');
  }
  // A redirect could lead back inside, so it is not followed.
  return fetch(url, { ...init, redirect: 'manual', signal: AbortSignal.timeout(15_000) });
}
