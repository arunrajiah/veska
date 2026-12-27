import type { Context } from 'hono';
import { getConnInfo } from '@hono/node-server/conninfo';
import { isPrivateAddress } from './safe-fetch.js';

/**
 * Who is calling, for rate limits. A forwarded address counts only when it was added by a
 * proxy on our own network; from anyone else the header is just something they typed.
 */
export function clientAddress(c: Context): string {
  const forwarded = c.req.header('x-forwarded-for')?.split(',').map((s) => s.trim()).filter(Boolean);
  let peer: string | undefined;
  try {
    peer = getConnInfo(c).remote.address;
  } catch {
    // Not from a socket: the agent calling its own API, or a test.
  }
  if (forwarded?.length && (!peer || isPrivateAddress(peer))) return forwarded[forwarded.length - 1]!;
  return peer ?? 'internal';
}
