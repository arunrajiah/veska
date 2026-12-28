import { serverFetch } from '@/lib/api.js';
import { errorText, type Person } from './_api';

/** Server-side read that keeps the reason for a failure, so the page can show it. */
export async function load<T>(path: string): Promise<{ data: T | null; error: string | null; status: number }> {
  try {
    const res = await serverFetch(path);
    if (!res.ok) return { data: null, error: await errorText(res), status: res.status };
    return { data: (await res.json()) as T, error: null, status: res.status };
  } catch {
    return { data: null, error: 'Could not reach the server.', status: 0 };
  }
}

/** Names are a nicety: without them the pages still work and show the stored value. */
export async function loadPeople(): Promise<Person[]> {
  return (await load<{ users: Person[] }>('/users')).data?.users ?? [];
}
