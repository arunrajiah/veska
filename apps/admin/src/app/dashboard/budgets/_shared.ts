export interface LineItem {
  id: string;
  category: string;
  description: string | null;
  /** A number inside a budget, a text like "120.00" from the line item routes. */
  plannedAmount: number | string;
  entityType: string | null;
  notes: string | null;
  sortOrder: number;
}

export interface Budget {
  id: string;
  name: string;
  description: string | null;
  fiscalYear: number;
  period: string;
  quarter: number | null;
  month: number | null;
  currency: string;
  status: string;
  createdAt: string;
  lineItems?: LineItem[];
}

/** Which records count as the actual amount of a line. */
export const SOURCES = [
  { value: 'Expense', label: 'Expenses' },
  { value: 'Invoice', label: 'Invoices' },
  { value: 'PurchaseOrder', label: 'Purchase orders' },
  { value: '', label: 'Nothing (plan only)' },
];

export function fmt(amount: number, currency: string): string {
  return new Intl.NumberFormat('en-US', { style: 'currency', currency }).format(amount);
}

export function periodLabel(b: Budget): string {
  if (b.period === 'monthly' && b.month) {
    const month = new Date(Date.UTC(b.fiscalYear, b.month - 1)).toLocaleString('en-US', {
      month: 'long',
      timeZone: 'UTC',
    });
    return `${month} ${b.fiscalYear}`;
  }
  if (b.period === 'quarterly' && b.quarter) return `Q${b.quarter} ${b.fiscalYear}`;
  return `Annual ${b.fiscalYear}`;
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
