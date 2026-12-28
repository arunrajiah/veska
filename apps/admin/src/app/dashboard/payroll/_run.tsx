import { formatCurrency } from '@/lib/currency';

/** A row of /payroll-runs. Amounts arrive as strings. */
export interface PayrollRun {
  id: string;
  name: string;
  period: 'monthly' | 'bi-weekly' | 'weekly';
  periodStart: string;
  periodEnd: string;
  status: 'draft' | 'processing' | 'approved' | 'paid' | 'cancelled';
  currency: string;
  totalGross: string;
  totalDeductions: string;
  totalNet: string;
  employeeCount: number;
  notes: string | null;
  paidAt: string | null;
}

export const money = (amount: string | number, currency: string) =>
  formatCurrency(Number(amount), currency);

/** Periods are plain days, so they are shown without a time zone shift. */
export function day(value: string): string {
  return new Date(`${value.slice(0, 10)}T00:00:00Z`).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    timeZone: 'UTC',
  });
}

const STATUS: Record<string, string> = {
  draft: 'bg-gray-100 text-gray-600',
  processing: 'bg-blue-50 text-blue-700',
  approved: 'bg-indigo-50 text-indigo-700',
  paid: 'bg-green-50 text-green-700',
  cancelled: 'bg-red-50 text-red-600',
};

export function StatusBadge({ status }: { status: string }) {
  return (
    <span
      className={`text-xs px-2 py-0.5 rounded-full font-medium capitalize ${STATUS[status] ?? 'bg-gray-100 text-gray-600'}`}
    >
      {status}
    </span>
  );
}
