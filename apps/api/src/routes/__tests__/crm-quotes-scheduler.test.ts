import { describe, it, expect, beforeEach, vi } from 'vitest';

const h = vi.hoisted(() => ({ execute: vi.fn() }));
vi.mock('../../shared.js', async () => {
  const { sharedModuleMock } = await import('./_harness.js');
  return sharedModuleMock(h.execute);
});
vi.mock('../../workers/email-worker.js', () => ({ sendEmail: vi.fn(async () => 'sent') }));

import { Hono } from 'hono';
import { mountRouter, req, rows, sqlOf, TENANT_ID } from './_harness.js';
import { crmQuotesRouter, publicQuotesRouter } from '../crm-quotes.js';
import { crmSchedulerRouter, publicBookingRouter, trackingRouter } from '../crm-scheduler.js';

const quotes = mountRouter(crmQuotesRouter as never);
const sched = mountRouter(crmSchedulerRouter as never);

beforeEach(() => {
  h.execute.mockReset();
});

describe('quotes', () => {
  it('validates items and header before touching the database', async () => {
    expect((await req(quotes, 'POST', '/', { dealId: 'd', items: [] })).status).toBe(400);
    expect((await req(quotes, 'POST', '/', { dealId: 'd', items: [{ description: 'x' }], discountPct: 150 })).status).toBe(400);
    expect((await req(quotes, 'POST', '/', { dealId: 'd', items: [{ description: 'x' }], currency: 'dollars' })).status).toBe(400);
    expect((await req(quotes, 'POST', '/', { items: [{ description: 'x' }] })).status).toBe(400);
    expect(h.execute).not.toHaveBeenCalled();
  });

  it('404s for a deal outside the tenant', async () => {
    h.execute.mockResolvedValueOnce(rows([]));
    expect((await req(quotes, 'POST', '/', { dealId: 'other', items: [{ description: 'x' }] })).status).toBe(404);
    expect(sqlOf(h.execute.mock.calls[0]![0])).toContain(TENANT_ID);
  });

  it('refuses to edit a sent quote', async () => {
    h.execute.mockResolvedValueOnce(rows([{ status: 'sent', discountPct: '0' }]));
    expect((await req(quotes, 'PATCH', '/q1', { discountPct: 5 })).status).toBe(409);
  });

  it('requires a signer name to record an offline acceptance', async () => {
    expect((await req(quotes, 'POST', '/q1/mark-accepted', {})).status).toBe(400);
  });

  it('rejects malformed public tokens without a query', async () => {
    const pub = new Hono().route('/', publicQuotesRouter);
    expect((await pub.request('/not-a-token')).status).toBe(404);
    expect(h.execute).not.toHaveBeenCalled();
  });
});

describe('scheduler', () => {
  it('validates booking page settings', async () => {
    expect((await req(sched, 'POST', '/pages', { durationMinutes: 30 })).status).toBe(400);
    expect((await req(sched, 'POST', '/pages', { name: 'x', durationMinutes: 2 })).status).toBe(400);
    expect((await req(sched, 'POST', '/pages', { name: 'x', maxDaysAhead: 365 })).status).toBe(400);
    expect(h.execute).not.toHaveBeenCalled();
  });

  it('rejects malformed booking keys without a query', async () => {
    const pub = new Hono().route('/', publicBookingRouter);
    expect((await pub.request('/../../etc')).status).toBe(404);
    expect(h.execute).not.toHaveBeenCalled();
  });
});

describe('tracking', () => {
  const track = new Hono().route('/', trackingRouter);
  it('always serves the pixel but only records signed opens', async () => {
    const r = await track.request('/o/t1/forged.gif');
    expect(r.status).toBe(200);
    expect(r.headers.get('content-type')).toBe('image/gif');
    expect(h.execute).not.toHaveBeenCalled();
  });

  it('never redirects to an unsigned URL', async () => {
    expect((await track.request('/c/t1?u=https%3A%2F%2Fevil.example&s=nope')).status).toBe(400);
    expect((await track.request('/c/t1?u=javascript%3Aalert(1)&s=nope')).status).toBe(400);
  });
});
