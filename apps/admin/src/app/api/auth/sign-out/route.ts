import { cookies } from 'next/headers';
import { NextResponse } from 'next/server';
import { sessionEnded } from '@/lib/session-check';

const API_BASE = process.env.API_URL ?? process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:3001';

// The session cookie is HttpOnly, so only the server can remove it.
async function clearSession() {
  const store = await cookies();
  for (const name of ['veska_session', 'veska_identity', 'veska_tenant']) store.delete(name);
}

/** Where the dashboard sends people whose session has ended. Does nothing to a live session. */
export async function GET() {
  const ended = await sessionEnded();
  if (ended) await clearSession();
  return new NextResponse(null, { status: 307, headers: { Location: ended ? '/login' : '/dashboard' } });
}

export async function POST() {
  const token = (await cookies()).get('veska_session')?.value;
  if (token) {
    await fetch(`${API_BASE}/auth/logout`, { method: 'POST', headers: { Authorization: `Bearer ${token}` } }).catch(() => undefined);
  }
  await clearSession();
  return NextResponse.json({ ok: true });
}
