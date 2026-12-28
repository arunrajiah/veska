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
  /** Set when it was matched from a bank statement, so that the match can be undone. */
  bankLineId?: string;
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
      payments: [...payments, { amount: amount / 100, date: p.date, ...(p.method ? { method: p.method } : {}), ...(p.bankLineId ? { bankLineId: p.bankLineId } : {}) }],
    },
  };
}

/** Takes back the payment that a bank line made. `status` is what the invoice was before it. */
export function removeBankPayment(d: Data, bankLineId: string, status: string): Data | null {
  const payments = (Array.isArray(d['payments']) ? d['payments'] : []) as Array<Data>;
  const gone = payments.find((p) => p['bankLineId'] === bankLineId);
  if (!gone) return null;
  const left = payments.filter((p) => p !== gone);
  const paid = paidCents(d) - (cents(gone['amount']) ?? 0);
  const next: Data = { ...d, amount_paid: paid / 100, payments: left, status: d['status'] === 'paid' ? status : d['status'] };
  delete next['paid_at'];
  const last = left[left.length - 1];
  if (last) next['payment_date'] = last['date'];
  else { delete next['payment_date']; delete next['payment_method']; }
  return next;
}
