/** What an invoice is worth, what was paid and what is still owed. Works in cents to avoid drift. */

type Data = Record<string, unknown>;

const cents = (v: unknown): number | null => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? Math.round(n * 100) : null;
};

export const totalCents = (d: Data): number => cents(d['total']) ?? cents(d['amount']) ?? 0;

export function paidCents(d: Data): number {
  return cents(d['amount_paid']) ?? (d['status'] === 'paid' ? totalCents(d) : 0);
}

/** Still owed, in currency units. */
export const balanceOf = (d: Data): number => (totalCents(d) - paidCents(d)) / 100;

export interface Payment {
  /** Left out: whatever is still owed. */
  amount?: number;
  date: string;
  method?: string;
}

/** Adds a payment. The invoice becomes paid once nothing is owed; until then it stays open. */
export function applyPayment(d: Data, p: Payment): { data: Data; paid: number } | { error: string } {
  const status = String(d['status'] ?? 'draft');
  if (status === 'paid') return { error: 'This invoice is already paid' };
  if (['void', 'cancelled', 'rejected'].includes(status)) return { error: `This invoice is ${status}` };
  if (status === 'pending_approval') return { error: 'This invoice is still waiting for approval' };
  const owed = totalCents(d) - paidCents(d);
  const amount = p.amount === undefined ? owed : Math.round(p.amount * 100);
  if (amount <= 0) return { error: 'Nothing is owed on this invoice' };
  if (amount > owed) return { error: `Only ${(owed / 100).toFixed(2)} is still owed on this invoice` };
  const done = amount === owed;
  const payments = Array.isArray(d['payments']) ? d['payments'] : [];
  return {
    paid: amount / 100,
    data: {
      ...d,
      // A payment on a draft means the customer has it.
      status: done ? 'paid' : status === 'draft' ? 'sent' : status,
      amount_paid: (paidCents(d) + amount) / 100,
      payment_date: p.date,
      ...(p.method ? { payment_method: p.method } : {}),
      ...(done ? { paid_at: new Date().toISOString() } : {}),
      payments: [...payments, { amount: amount / 100, date: p.date, ...(p.method ? { method: p.method } : {}) }],
    },
  };
}
