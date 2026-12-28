import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ execute: vi.fn(), capabilities: [] as string[] }));
vi.mock('../../shared.js', async () => {
  const { sharedModuleMock } = await import('./_harness.js');
  return sharedModuleMock(h.execute);
});

import { mountRouter, req, rows, sqlOf, TENANT_ID } from './_harness.js';
import { dashboardRouter } from '../dashboard.js';

const app = mountRouter(dashboardRouter as never);
const alert = {
  createdAt: '2026-12-28 11:30:00+05:30',
  data: {
    summary: 'Travel is over budget.',
    anomalies: [
      { type: 'budget_overrun', description: 'Travel', entityId: 'line1', metadata: { budgetId: 'b1' } },
      { type: 'sla_breach', description: 'Late', entityId: 't1' },
    ],
  },
};

beforeEach(() => {
  h.execute.mockReset();
  h.execute.mockImplementation(async (q: unknown) =>
    sqlOf(q).includes('userRoles') ? rows([{ name: 'r', capabilities: h.capabilities }]) : rows([alert]));
});

describe('GET /alerts', () => {
  it('returns the latest alert, with links to the budget and the ticket', async () => {
    h.capabilities = ['invoices:read'];
    const res = await req(app, 'GET', '/alerts');
    expect(res.body).toEqual({
      summary: 'Travel is over budget.',
      generatedAt: '2026-12-28T06:00:00.000Z',
      items: [
        { type: 'budget_overrun', description: 'Travel', targetId: 'b1' },
        { type: 'sla_breach', description: 'Late', targetId: 't1' },
      ],
    });
    expect(sqlOf(h.execute.mock.calls[0]![0])).toContain(TENANT_ID);
  });

  it('keeps money matters from members who may not see invoices', async () => {
    h.capabilities = ['support:read'];
    const res = await req(app, 'GET', '/alerts');
    expect(res.body).toMatchObject({ summary: null, items: [{ type: 'sla_breach' }] });
    expect((res.body as { items: unknown[] }).items).toHaveLength(1);
  });

  it('is empty when the last scan found nothing', async () => {
    h.execute.mockResolvedValueOnce(rows([]));
    expect((await req(app, 'GET', '/alerts')).body).toEqual({ summary: null, items: [], generatedAt: null });
  });
});
