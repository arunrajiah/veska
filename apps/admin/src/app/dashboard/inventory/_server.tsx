// Server-side loading for the inventory, purchasing, sales and catalog screens.
import { serverFetch } from '@/lib/api.js';
import { errorText } from './_shared.js';

/** Load JSON; on failure return the fallback plus the message to show. */
export async function load<T>(
  path: string,
  fallback: T,
): Promise<{ data: T; error: string | null; status: number }> {
  try {
    const res = await serverFetch(path);
    const text = await res.text();
    if (!res.ok) return { data: fallback, error: errorText(res.status, text), status: res.status };
    return { data: JSON.parse(text) as T, error: null, status: res.status };
  } catch {
    return { data: fallback, error: 'The API could not be reached', status: 0 };
  }
}

/** The company's own currency, from Settings. */
export async function baseCurrency(): Promise<string> {
  const { data } = await load<{ baseCurrency?: string }>('/currencies/settings', {});
  return data.baseCurrency ?? 'USD';
}

export function LoadError({ errors }: { errors: Array<string | null> }) {
  const messages = [...new Set(errors.filter(Boolean))];
  if (!messages.length) return null;
  return (
    <div className="mx-8 mt-6 border border-red-200 bg-red-50 text-red-700 text-sm rounded-lg px-4 py-3">
      Some data could not be loaded: {messages.join('. ')}
    </div>
  );
}
