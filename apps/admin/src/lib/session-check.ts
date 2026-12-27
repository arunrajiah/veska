import { cookies } from 'next/headers';

const API_BASE = process.env.API_URL ?? process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:3001';

/** True only when the API says this session is over. An unreachable API signs nobody out. */
export async function sessionEnded(): Promise<boolean> {
  const token = (await cookies()).get('veska_session')?.value;
  if (!token) return true;
  try {
    const res = await fetch(`${API_BASE}/auth/sessions`, { headers: { Authorization: `Bearer ${token}` }, cache: 'no-store' });
    return res.status === 401;
  } catch {
    return false;
  }
}
