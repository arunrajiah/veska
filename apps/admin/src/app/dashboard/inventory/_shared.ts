// Small helpers shared by the inventory, purchasing, sales and catalog screens.
// Safe to import from client components.
import { apiRequest } from '@/lib/api-client';

/** The readable part of an API error body: { error: "text" } or a validation error. */
export function errorText(status: number, body: string): string {
  try {
    const { error } = JSON.parse(body) as {
      error?:
        | string
        | { issues?: Array<{ path?: Array<string | number>; message: string }>; message?: string };
    };
    if (typeof error === 'string') return error;
    let issues = error?.issues;
    // Some validator versions send the issue list as JSON text inside the message.
    if (!issues && error?.message?.startsWith('['))
      issues = JSON.parse(error.message) as typeof issues;
    if (issues?.length) {
      return issues
        .map((i) => `${(i.path ?? []).join(' ')}: ${i.message}`.replace(/^: /, ''))
        .join('. ');
    }
    if (error?.message) return error.message;
  } catch {
    // not JSON
  }
  return `The request failed (${status})`;
}

/** Call the API from the browser; throws an Error with the API's own message. */
export async function send<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await apiRequest(path, {
    method,
    cache: 'no-store',
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(errorText(res.status, text));
  return (text ? JSON.parse(text) : undefined) as T;
}

export function money(value: unknown, currency: string): string {
  const n = Number(value ?? 0);
  return new Intl.NumberFormat('en-US', { style: 'currency', currency }).format(
    Number.isFinite(n) ? n : 0,
  );
}

/** Dates without a time are shown as written, not shifted to the viewer's time zone. */
export function fmtDate(value?: string | null): string {
  if (!value) return '-';
  const d = new Date(value);
  if (isNaN(d.getTime())) return '-';
  return d.toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    ...(value.length === 10 ? { timeZone: 'UTC' } : {}),
  });
}

/** Today as YYYY-MM-DD in local time. */
export function today(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export const label = (status: string) => status.replace(/_/g, ' ');

export interface ProductOption {
  id: string;
  data: { name?: string; sku?: string; unit_price?: number | null; cost_price?: number | null };
}

export interface WarehouseOption {
  id: string;
  data: { name?: string };
}

export const PO_STATUS_COLORS: Record<string, string> = {
  draft: 'bg-gray-100 text-gray-600',
  pending_approval: 'bg-yellow-100 text-yellow-700',
  approved: 'bg-indigo-100 text-indigo-700',
  ordered: 'bg-blue-100 text-blue-700',
  partial_received: 'bg-orange-100 text-orange-700',
  received: 'bg-green-100 text-green-700',
  cancelled: 'bg-red-100 text-red-600',
};

export const SO_STATUSES = [
  'draft',
  'confirmed',
  'picking',
  'shipped',
  'delivered',
  'cancelled',
] as const;

export const SO_STATUS_COLORS: Record<string, string> = {
  draft: 'bg-gray-100 text-gray-600',
  confirmed: 'bg-blue-50 text-blue-700',
  picking: 'bg-yellow-50 text-yellow-700',
  shipped: 'bg-indigo-50 text-indigo-700',
  delivered: 'bg-green-50 text-green-700',
  cancelled: 'bg-red-50 text-red-600',
};
