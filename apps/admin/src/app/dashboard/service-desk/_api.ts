import { apiRequest } from '@/lib/api-client';

/** Readable text for a failed response: the API's own message, its validation issues, or the status. */
export async function errorText(res: Response): Promise<string> {
  const body = (await res.json().catch(() => null)) as {
    error?: string | { issues?: { path?: (string | number)[]; message: string }[] };
  } | null;
  if (typeof body?.error === 'string') return body.error;
  const issues = body?.error?.issues;
  if (issues?.length) {
    return issues.map((i) => (i.path?.length ? `${i.path.join('.')}: ${i.message}` : i.message)).join('. ');
  }
  if (res.status === 403) return 'You do not have permission to do this.';
  return `The request failed (${res.status}).`;
}

/** Call the API from the browser. Throws an Error whose message can be shown to the user. */
export async function callApi<T>(path: string, method = 'GET', body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await apiRequest(path, {
      method,
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
  } catch {
    throw new Error('Could not reach the server. Please try again.');
  }
  if (!res.ok) throw new Error(await errorText(res));
  return (await res.json()) as T;
}

export function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : 'Something went wrong.';
}

export interface Person {
  id: string;
  name: string | null;
  email: string;
  identityId: string | null;
}

export function personName(p: Person): string {
  return p.name || p.email;
}

/** Records store the identity id of a person; show the name when we know it. */
export function nameFor(people: Person[], id?: string | null): string | null {
  if (!id) return null;
  const p = people.find((x) => x.identityId === id || x.id === id);
  return p ? personName(p) : id;
}
