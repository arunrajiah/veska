import { describe, it, expect, beforeEach, vi } from 'vitest';

const h = vi.hoisted(() => ({ execute: vi.fn() }));
vi.mock('../../shared.js', async () => {
  const { sharedModuleMock } = await import('./_harness.js');
  return sharedModuleMock(h.execute);
});

import { Hono } from 'hono';
import { mountRouter, req, rows, sqlOf, TENANT_ID } from './_harness.js';
import { crmIntelRouter, publicFormsRouter } from '../crm-intel.js';

const app = mountRouter(crmIntelRouter as never);
const pub = new Hono().route('/', publicFormsRouter);

beforeEach(() => {
  h.execute.mockReset();
});

describe('crm-intel activities', () => {
  it('rejects unknown activity types and records without a parent', async () => {
    expect((await req(app, 'POST', '/activities', { type: 'fax', contactId: 'c' })).status).toBe(400);
    expect((await req(app, 'POST', '/activities', { type: 'call' })).status).toBe(400);
    expect(h.execute).not.toHaveBeenCalled();
  });

  it('creates a note via the AI notes shortcut, scoped to the tenant', async () => {
    h.execute.mockResolvedValueOnce(rows([{ id: 'a1', type: 'note' }]));
    const res = await req(app, 'POST', '/notes', { content: 'Called, wants a demo', contactId: 'c1', authorId: 'u1' });
    expect(res.status).toBe(201);
    const q = sqlOf(h.execute.mock.calls[0]![0]);
    expect(q).toContain(TENANT_ID);
    expect(q).toContain('Called, wants a demo');
  });
});

describe('crm-intel deals', () => {
  it('requires a lost reason when marking a deal lost', async () => {
    const res = await req(app, 'PATCH', '/deals/d1/stage', { status: 'lost' });
    expect(res.status).toBe(400);
  });

  it('returns a weighted forecast', async () => {
    h.execute.mockResolvedValueOnce(rows([
      { id: '1', value: '1000', status: 'open', probability: 50, expectedCloseDate: '2026-12-01' },
    ]));
    const res = await req(app, 'GET', '/forecast');
    expect(res.status).toBe(200);
    expect((res.body as { totals: { weighted: number } }).totals.weighted).toBe(500);
  });
});

describe('crm-intel merge', () => {
  it('validates input', async () => {
    expect((await req(app, 'POST', '/contacts/merge', { primaryId: 'a', duplicateIds: ['a'] })).status).toBe(400);
  });

  it('404s when a duplicate belongs to another tenant (not returned by the scoped query)', async () => {
    h.execute.mockResolvedValueOnce(rows([{ id: 'a', name: 'A' }]));
    const res = await req(app, 'POST', '/contacts/merge', { primaryId: 'a', duplicateIds: ['b'] });
    expect(res.status).toBe(404);
  });
});

describe('industry presets', () => {
  it('404s for an unknown preset', async () => {
    expect((await req(app, 'POST', '/industry-presets/nope/apply')).status).toBe(404);
  });
});

describe('public web forms', () => {
  it('silently drops honeypot submissions', async () => {
    h.execute.mockResolvedValueOnce(rows([{ id: 'f1', tenantId: TENANT_ID, fields: ['name', 'email'], active: true }]));
    const res = await req(pub, 'POST', '/key123', { name: 'Bot', email: 'b@x.io', _hp: 'spam' });
    expect(res.status).toBe(200);
    expect(h.execute).toHaveBeenCalledTimes(1);
  });

  it('rejects submissions without email or phone', async () => {
    h.execute.mockResolvedValueOnce(rows([{ id: 'f1', tenantId: TENANT_ID, fields: ['name', 'email'], active: true }]));
    const res = await req(pub, 'POST', '/key123', { name: 'Ann' });
    expect(res.status).toBe(400);
  });

  it('creates a new contact with round-robin owner and logs the submission', async () => {
    h.execute
      .mockResolvedValueOnce(rows([{ id: 'f1', name: 'Demo', tenantId: TENANT_ID, fields: ['name', 'email'], ownerIds: ['u1', 'u2'], rrIndex: 1, active: true }]))
      .mockResolvedValueOnce(rows([])) // no existing contact
      .mockResolvedValue(rows([{ id: 'c9' }]));
    const res = await req(pub, 'POST', '/key123', { name: 'Ann', email: 'Ann@Acme.io', notAllowed: 'x' });
    expect(res.status).toBe(200);
    const insert = sqlOf(h.execute.mock.calls[2]![0]);
    expect(insert).toContain('ann@acme.io');
    expect(insert).toContain('u2');
    expect(insert).not.toContain('notAllowed');
  });

  it('404s for an unknown or inactive form', async () => {
    h.execute.mockResolvedValueOnce(rows([]));
    expect((await req(pub, 'POST', '/missing', { email: 'a@b.co' })).status).toBe(404);
  });
});
