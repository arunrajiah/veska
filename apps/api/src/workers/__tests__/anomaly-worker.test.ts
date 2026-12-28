import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Database } from '@veska/core';

vi.mock('../../services/exchange-rates.service.js', () => ({ getExchangeRates: async () => ({ USD: 1, EUR: 0.5 }) }));

import { rows, sqlOf } from '../../routes/__tests__/_harness.js';
import { budgetDateRange } from '../../lib/budget-actuals.js';
import { scanAnomalies } from '../anomaly-worker.js';

type Answer = (query: string) => unknown[];

/** Answers each query by what it reads, whatever the order. */
const answers: Record<'tenants' | 'budgets' | 'actuals' | 'tickets' | 'invoices' | 'contracts', Answer> = {
  tenants: () => [], budgets: () => [], actuals: () => [], tickets: () => [], invoices: () => [], contracts: () => [],
};
const execute = vi.fn(async (query: unknown) => {
  const text = sqlOf(query);
  const kind = text.includes('FROM \\"tenants\\"') ? 'tenants'
    : text.includes('budgetLineItems') ? 'budgets'
    : text.includes('serviceTickets') ? 'tickets'
    : text.includes('FROM \\"contracts\\"') ? 'contracts'
    : text.includes('AS total') ? 'actuals' : 'invoices';
  return rows(answers[kind](text));
});
const db = { execute } as unknown as Database;
const enqueue = vi.fn(async () => 'job');
const scan = () => scanAnomalies(db, { enqueue });

const line = (over = {}) => ({
  lineItemId: 'l1', budgetId: 'b1', budgetName: 'Ops', currency: 'EUR', category: 'Travel', entityType: 'Expense',
  plannedAmount: '100.00', fiscalYear: 2026, period: 'quarterly', quarter: 2, month: null, ...over,
});
const ticket = { ticketId: 't1', number: 'TKT-0001', title: 'Server down', priority: 'critical', slaHours: 4, createdAt: '2026-01-01' };

beforeEach(() => {
  vi.clearAllMocks();
  enqueue.mockImplementation(async () => 'job');
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  for (const key of Object.keys(answers) as Array<keyof typeof answers>) answers[key] = () => [];
  answers.tenants = () => [{ id: 'A' }];
});

describe('anomaly scan', () => {
  it('queues nothing when all is well', async () => {
    await scan();
    expect(enqueue).not.toHaveBeenCalled();
  });

  it.each([
    ['110.00', '100.00', null],
    ['110.01', '100.00', 'is 10% over plan (actual: 110.01 EUR, planned: 100.00 EUR)'],
    ['250', '100.00', 'is 150% over plan'],
    ['5', '0', 'has spending but nothing planned'],
    ['0', '0', null],
  ])('spent %s of %s', async (total, plannedAmount, text) => {
    answers.budgets = () => [line({ plannedAmount })];
    answers.actuals = () => [{ total }];
    await scan();
    if (text === null) return expect(enqueue).not.toHaveBeenCalled();
    expect(enqueue).toHaveBeenCalledWith('ai.anomaly_summary', {
      tenantId: 'A',
      anomalies: [expect.objectContaining({ type: 'budget_overrun', entityId: 'l1', description: expect.stringContaining(text) })],
    });
  });

  it('counts each budget over its own period', async () => {
    answers.budgets = () => [line(), line({ lineItemId: 'l2', budgetId: 'b2', period: 'monthly', month: 2, quarter: null })];
    const seen: string[] = [];
    answers.actuals = (q) => { seen.push(q); return [{ total: '0' }]; };
    await scan();
    expect(seen).toHaveLength(2);
    expect(seen[0]).toContain('2026-04-01');
    expect(seen[0]).toContain('2026-06-30');
    expect(seen[1]).toContain('2026-02-28');
  });

  it('reports tickets, invoices and contracts together', async () => {
    answers.tickets = () => [ticket];
    answers.invoices = () => [{ invoiceId: 'i1', number: 'INV-1', dueDate: '2026-01-01', amount: '40.00', currency: 'USD' }];
    answers.contracts = () => [{ contractId: 'c1', title: 'Lease', endDate: '2026-01-31' }];
    await scan();
    const [, job] = enqueue.mock.calls[0] as unknown as [string, { anomalies: Array<{ type: string; description: string }> }];
    expect(job.anomalies.map((a) => a.type)).toEqual(['sla_breach', 'overdue_invoice', 'expiring_contract']);
    expect(job.anomalies[0]!.description).toContain('TKT-0001 "Server down"');
    expect(job.anomalies[1]!.description).toContain('owed: 40.00 USD');
  });

  it('keeps going when a check fails, and then reports the failure', async () => {
    answers.tenants = () => [{ id: 'A' }, { id: 'B' }];
    answers.budgets = (q) => { if (q.includes('"A"')) throw new Error('boom'); return []; };
    answers.tickets = () => [ticket];
    await expect(scan()).rejects.toThrow('budgetOverruns (tenant A)');
    expect(enqueue.mock.calls.map((c) => (c as unknown as [string, { tenantId: string }])[1].tenantId)).toEqual(['A', 'B']);
  });

  it('keeps going when a summary cannot be queued', async () => {
    answers.tenants = () => [{ id: 'A' }, { id: 'B' }];
    answers.tickets = () => [ticket];
    enqueue.mockRejectedValueOnce(new Error('redis is down'));
    await expect(scan()).rejects.toThrow('enqueue (tenant A)');
    expect(enqueue).toHaveBeenCalledTimes(2);
  });
});

describe('budget periods', () => {
  it.each([
    [2026, 'annual', null, null, '2026-01-01', '2026-12-31'],
    [2026, 'quarterly', 4, null, '2026-10-01', '2026-12-31'],
    [2028, 'monthly', null, 2, '2028-02-01', '2028-02-29'],
  ] as const)('%s %s', (year, period, quarter, month, startDate, endDate) =>
    expect(budgetDateRange(year, period, quarter, month)).toEqual({ startDate, endDate }));
});
