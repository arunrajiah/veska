import { apiRequest } from '@/lib/api-client';

export const input = 'mt-1 block w-full rounded border border-gray-300 px-2 py-1.5';
export const button = 'inline-flex items-center gap-1 rounded-md border border-gray-300 px-3 py-1.5 text-sm text-gray-700 hover:bg-gray-50 disabled:opacity-50';
export const main = 'rounded-md bg-indigo-600 px-3 py-2 text-sm font-medium text-white disabled:opacity-50';

export async function request<T>(path: string, method = 'GET', body?: object): Promise<{ data?: T; error?: string }> {
  const r = await apiRequest(path, { method, cache: 'no-store', ...(body ? { body: JSON.stringify(body) } : {}) }).catch(() => null);
  const d = ((await r?.json().catch(() => ({}))) ?? {}) as T & { error?: unknown };
  return r?.ok ? { data: d } : { error: typeof d.error === 'string' ? d.error : 'That did not work. Try again.' };
}
