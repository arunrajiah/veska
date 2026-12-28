export interface Asset {
  id: string;
  name: string;
  category: string;
  serialNumber: string | null;
  purchaseDate: string | null;
  purchasePrice: string;
  currency: string;
  depreciationMethod: string;
  usefulLifeYears: number;
  salvageValue: string;
  assignedTo: string | null;
  location: string | null;
  status: string;
  notes: string | null;
  /** Worked out by the server from the price, age and depreciation method. */
  currentBookValue: number;
}

export const CATEGORIES = ['equipment', 'vehicle', 'property', 'software', 'furniture', 'other'];
export const STATUSES = ['active', 'maintenance', 'retired', 'disposed'];
export const DEPRECIATION_METHODS = [
  { value: 'straight-line', label: 'Straight line' },
  { value: 'declining-balance', label: 'Declining balance' },
  { value: 'none', label: 'None' },
];

export const STATUS_COLORS: Record<string, string> = {
  active: 'bg-green-100 text-green-700',
  maintenance: 'bg-amber-100 text-amber-700',
  retired: 'bg-gray-100 text-gray-500',
  disposed: 'bg-red-100 text-red-600',
};

export const CATEGORY_COLORS: Record<string, string> = {
  property: 'bg-blue-100 text-blue-700',
  software: 'bg-violet-100 text-violet-700',
  vehicle: 'bg-sky-100 text-sky-700',
  furniture: 'bg-amber-100 text-amber-700',
  equipment: 'bg-orange-100 text-orange-700',
  other: 'bg-gray-100 text-gray-600',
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

/** The fields of the add and edit forms, as the server expects them. */
export function assetBody(fd: FormData) {
  const text = (name: string) => (fd.get(name) as string).trim();
  return {
    name: text('name'),
    category: text('category'),
    assignedTo: text('assignedTo'),
    location: text('location'),
    purchaseDate: text('purchaseDate'),
    purchasePrice: Number(fd.get('purchasePrice')),
    currency: text('currency'),
    depreciationMethod: text('depreciationMethod'),
    usefulLifeYears: Number(fd.get('usefulLifeYears')),
    salvageValue: Number(fd.get('salvageValue')),
    serialNumber: text('serialNumber'),
    notes: text('notes'),
  };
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
