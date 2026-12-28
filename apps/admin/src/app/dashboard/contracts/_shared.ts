export interface Contract {
  id: string;
  title: string;
  type: string;
  status: string;
  /** Our side of the contract. */
  partyA: string;
  /** The other side. */
  partyB: string;
  partyBEmail: string | null;
  value: string | null;
  currency: string | null;
  startDate: string | null;
  endDate: string | null;
  autoRenew: boolean;
  content: string | null;
  signedAt: string | null;
  signatureA: string | null;
  signatureB: string | null;
}

export interface ContractEvent {
  id: string;
  description: string | null;
  createdAt: string;
}

export const CONTRACT_TYPES = [
  { value: 'service', label: 'Service' },
  { value: 'vendor', label: 'Vendor' },
  { value: 'employment', label: 'Employment' },
  { value: 'nda', label: 'NDA' },
  { value: 'lease', label: 'Lease' },
  { value: 'custom', label: 'Custom' },
];

export function typeLabel(type: string): string {
  return CONTRACT_TYPES.find((t) => t.value === type)?.label ?? type;
}

export const STATUS_COLORS: Record<string, string> = {
  draft: 'bg-gray-100 text-gray-600',
  review: 'bg-yellow-100 text-yellow-700',
  sent: 'bg-blue-100 text-blue-700',
  signed: 'bg-violet-100 text-violet-700',
  active: 'bg-green-100 text-green-700',
  expired: 'bg-red-100 text-red-600',
  terminated: 'bg-red-100 text-red-700',
};

export const TYPE_COLORS: Record<string, string> = {
  vendor: 'bg-orange-100 text-orange-700',
  employment: 'bg-violet-100 text-violet-700',
  nda: 'bg-pink-100 text-pink-700',
  service: 'bg-sky-100 text-sky-700',
  lease: 'bg-amber-100 text-amber-700',
};

export const CURRENCIES = ['USD', 'EUR', 'GBP', 'INR', 'AED', 'SGD', 'AUD', 'CAD'];

export function fmtDate(d: string | null): string {
  if (!d) return '-';
  return new Date(d.slice(0, 10)).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    timeZone: 'UTC',
  });
}

export function fmtMoney(n: string | number | null, currency: string | null): string {
  if (n == null) return '-';
  return Number(n).toLocaleString('en-US', { style: 'currency', currency: currency || 'USD' });
}

/** Whole days from today until the date, negative once it has passed. */
export function daysUntil(d: string | null): number | null {
  if (!d) return null;
  const today = new Date();
  const start = Date.UTC(today.getFullYear(), today.getMonth(), today.getDate());
  return Math.round((new Date(d.slice(0, 10)).getTime() - start) / 86400000);
}

/** The readable reason a request failed. */
export async function errorOf(res: Response): Promise<string> {
  const body = (await res.json().catch(() => ({}))) as {
    error?: string | { issues?: { path?: (string | number)[]; message?: string }[] };
  };
  if (typeof body.error === 'string') return body.error;
  const issue = body.error?.issues?.[0];
  if (issue?.message) return `${String(issue.path?.at(-1) ?? 'Form')}: ${issue.message}`;
  return `Something went wrong (${res.status}). Please try again.`;
}
