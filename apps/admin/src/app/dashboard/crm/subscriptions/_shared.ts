export type Interval = 'weekly' | 'monthly' | 'quarterly' | 'annually';
export type Status = 'upcoming' | 'active' | 'paused' | 'canceled';
export interface Subscription {
  id: string; contactId: string | null; companyId: string | null; customer: string | null; customerKey: string; name: string; quantity: number; unitPrice: number; currency: string; interval: Interval; status: Status;
  startOn: string; termMonths: number | null; renewsOn: string | null; autoRenew: boolean; noticeDays: number; cancelOn: string | null; canceledOn: string | null; cancelReason: string | null; notes: string | null;
  recurringInvoiceId: string | null; nextInvoiceOn: string | null; billingStatus: string | null; amount: number; mrr: number;
}
export const EVERY: Record<Interval, string> = { weekly: 'week', monthly: 'month', quarterly: 'quarter', annually: 'year' };
export const STATUS: Record<Status, [string, string]> = {
  active: ['Active', 'bg-green-50 text-green-700'], upcoming: ['Upcoming', 'bg-blue-50 text-blue-700'], paused: ['Paused', 'bg-amber-50 text-amber-700'], canceled: ['Ended', 'bg-gray-100 text-gray-500'],
};
export const money = (n: number, currency: string, whole = false) => {
  try {
    return new Intl.NumberFormat(undefined, { style: 'currency', currency, ...(whole ? { maximumFractionDigits: 0 } : {}) }).format(n);
  } catch {
    return `${n.toFixed(2)} ${currency}`;
  }
};
/** Dates without a time must not move to the day before in western time zones. */
export const showDay = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString(undefined, { timeZone: 'UTC', dateStyle: 'medium' });
export const todayLocal = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
