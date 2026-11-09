import { describe, it, expect, beforeEach, vi } from 'vitest';

const h = vi.hoisted(() => ({ execute: vi.fn() }));
vi.mock('../../shared.js', async () => {
  const { sharedModuleMock } = await import('./_harness.js');
  return sharedModuleMock(h.execute);
});

import { mountRouter, req, rows, sqlOf, TENANT_ID } from './_harness.js';
import { crmRouter, contactRecord, dealRecord, companyRecord, slugify } from '../crm.js';

const app = mountRouter(crmRouter as never);

beforeEach(() => {
  h.execute.mockReset();
});

describe('record envelopes', () => {
  it('maps a contact row to the snake_case envelope the UI reads', () => {
    const r = contactRecord({ id: 'c1', name: 'Peter Van Gibbons', email: 'p@x.io', companyId: 'co1', companyName: 'Initech', ownerId: 'u1', lifecycleStage: 'lead', leadStatus: 'contacted', createdAt: new Date('2026-01-01T00:00:00Z') });
    expect(r).toMatchObject({ id: 'c1', createdAt: '2026-01-01T00:00:00.000Z' });
    expect(r.data).toMatchObject({ first_name: 'Peter', last_name: 'Van Gibbons', company: 'Initech', company_id: 'co1', assigned_to: 'u1', status: 'contacted', lifecycle_stage: 'lead' });
  });

  it('derives the legacy stage slug from status and stage name', () => {
    expect(dealRecord({ id: 'd', title: 'X', status: 'open', stageName: 'Trial / POC', value: '10.5' }).data).toMatchObject({ stage: 'trial_poc', value: 10.5 });
    expect(dealRecord({ id: 'd', title: 'X', status: 'won', stageName: 'Proposal' }).data.stage).toBe('closed_won');
    expect(dealRecord({ id: 'd', title: 'X', status: 'open', probability: null, stageProbability: 40 }).data.probability).toBe(40);
    expect(dealRecord({ id: 'd', title: 'X', status: 'open', expectedCloseDate: new Date('2026-12-31T00:00:00Z') }).data.close_date).toBe('2026-12-31');
  });

  it('maps company rollups', () => {
    expect(companyRecord({ id: 'c', name: 'A', employeeCount: 5, revenue: '100.00', contactCount: '3' }).data).toMatchObject({ size: 5, revenue: 100, contact_count: 3 });
  });

  it('slugifies stage names', () => {
    expect(slugify('Closed won')).toBe('closed_won');
    expect(slugify('  Sample / Trial ')).toBe('sample_trial');
  });
});

describe('validation', () => {
  it('rejects a contact with neither name nor email', async () => {
    expect((await req(app, 'POST', '/contacts', { phone: '1' })).status).toBe(400);
    expect(h.execute).not.toHaveBeenCalled();
  });

  it('rejects an invalid email and unknown lead status', async () => {
    expect((await req(app, 'POST', '/contacts', { firstName: 'A', email: 'nope' })).status).toBe(400);
    expect((await req(app, 'POST', '/leads', { name: 'A', status: 'hot' })).status).toBe(400);
  });

  it('rejects a deal without a name or with an out-of-range probability', async () => {
    expect((await req(app, 'POST', '/deals', { value: 1 })).status).toBe(400);
    expect((await req(app, 'POST', '/deals', { name: 'D', probability: 120 })).status).toBe(400);
  });

  it('requires a company name', async () => {
    expect((await req(app, 'POST', '/companies', { website: 'x.io' })).status).toBe(400);
  });
});

describe('tenant scoping', () => {
  it('scopes list queries to the tenant and applies paging', async () => {
    h.execute.mockResolvedValueOnce(rows([{ id: 'c1', name: 'A', lifecycleStage: 'contact' }]));
    const res = await req(app, 'GET', '/contacts?limit=5&offset=10&q=ann');
    expect(res.status).toBe(200);
    expect((res.body as Array<{ id: string }>)[0]!.id).toBe('c1');
    const q = sqlOf(h.execute.mock.calls[0]![0]);
    expect(q).toContain(TENANT_ID);
    expect(q).toContain('%ann%');
    expect(q).toContain('OFFSET');
  });

  it('404s for a deal outside the tenant', async () => {
    h.execute.mockResolvedValueOnce(rows([]));
    expect((await req(app, 'GET', '/deals/zzz')).status).toBe(404);
  });

  it('does not return a promoted contact from the leads endpoint', async () => {
    h.execute.mockResolvedValueOnce(rows([{ id: 'c1', name: 'A', lifecycleStage: 'contact' }]));
    expect((await req(app, 'GET', '/leads/c1')).status).toBe(404);
  });
});

describe('deal stage changes', () => {
  it('requires a lost reason when moving a deal to closed_lost', async () => {
    h.execute
      .mockResolvedValueOnce(rows([{ id: 'd1', status: 'open', stageId: 's1', stageName: 'Proposal' }])) // getDeal
      .mockResolvedValueOnce(rows([{ id: 's1', name: 'Proposal' }])); // ensureStages
    const res = await req(app, 'PATCH', '/deals/d1/stage', { stage: 'closed_lost' });
    expect(res.status).toBe(400);
    expect(res.text).toContain('lost_reason');
  });
});
