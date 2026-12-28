import { describe, expect, it } from 'vitest';
import { applyPayment, balanceOf } from '../invoice-money.js';
import { balanceSheet, guessType, journalProblem, profitAndLoss, type Balance } from '../ledger.js';
import { fromStripeAmount, toStripeAmount } from '../stripe.js';

const date = '2026-05-01';
const ok = (r: ReturnType<typeof applyPayment>) => { if ('error' in r) throw new Error(r.error); return r; };

describe('invoice payments', () => {
  it('takes a part payment, then the rest', () => {
    const first = ok(applyPayment({ status: 'sent', total: 100.1 }, { amount: 40, date }));
    expect(first.data).toMatchObject({ status: 'sent', amount_paid: 40 });
    expect(balanceOf(first.data)).toBe(60.1);
    const rest = ok(applyPayment(first.data, { date }));
    expect(rest.paid).toBe(60.1);
    expect(rest.data).toMatchObject({ status: 'paid', amount_paid: 100.1 });
    expect(rest.data['payments']).toHaveLength(2);
  });
  it('refuses what does not fit', () => {
    expect(applyPayment({ status: 'sent', total: 10 }, { amount: 11, date })).toEqual({ error: 'Only 10.00 is still owed on this invoice' });
    for (const status of ['paid', 'void', 'pending_approval', 'cancelled']) expect(applyPayment({ status, total: 10 }, { date })).toHaveProperty('error');
  });
  it('treats an old paid invoice without an amount as fully paid', () => expect(balanceOf({ status: 'paid', total: 10 })).toBe(0));
  it('knows currencies without cents', () => {
    expect(toStripeAmount(500000, 'JPY')).toBe(5000);
    expect(fromStripeAmount(5000, 'jpy')).toBe(500000);
    expect(toStripeAmount(1050, 'usd')).toBe(1050);
  });
});

describe('statements', () => {
  const b = (code: string, type: Balance['type'], balance: number): Balance => ({ code, name: code, type, standard: true, debits: 0, credits: 0, balance });
  const list = [b('1000', 'asset', 700), b('1100', 'asset', 500), b('2100', 'liability', 200), b('3000', 'equity', 300), b('4000', 'income', 1000), b('6100', 'expense', 300)];
  it('profit is income less expenses', () => expect(profitAndLoss(list).netProfit).toBe(700));
  it('both sides of the balance sheet agree once profit is counted', () => expect(balanceSheet(list)).toMatchObject({ totalAssets: 1200, totalLiabilities: 200, totalEquity: 1000, balanced: true }));
  it('guesses a type for codes from before accounts were checked', () => expect([guessType('1999'), guessType('4100'), guessType('7000')]).toEqual(['asset', 'income', 'expense']));
});

describe('manual journals', () => {
  const codes = new Set(['1000', '3000']);
  const lines = [{ accountCode: '1000', debit: 500, credit: 0 }, { accountCode: '3000', debit: 0, credit: 500 }];
  it('accepts a balanced one', () => expect(journalProblem(lines, codes, date, null)).toBeNull());
  it('refuses the rest', () => {
    expect(journalProblem([lines[0]!, { ...lines[1]!, credit: 499 }], codes, date, null)).toMatch(/balance/);
    expect(journalProblem([{ ...lines[0]!, accountCode: '9' }, lines[1]!], codes, date, null)).toMatch(/no account 9/);
    expect(journalProblem([{ ...lines[0]!, credit: 500 }, lines[1]!], codes, date, null)).toMatch(/either/);
    expect(journalProblem(lines, codes, date, date)).toMatch(/closed/);
  });
});
