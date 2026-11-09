import { describe, it, expect, beforeEach, vi } from 'vitest';

const h = vi.hoisted(() => ({ execute: vi.fn() }));
vi.mock('../../shared.js', async () => {
  const { sharedModuleMock } = await import('./_harness.js');
  return sharedModuleMock(h.execute);
});

import { mountRouter, req, rows, sqlOf, TENANT_ID } from './_harness.js';
import { crmSequencesRouter, SEQUENCE_TEMPLATES } from '../crm-sequences.js';
import { validateSteps } from '../../lib/sequences.js';

const app = mountRouter(crmSequencesRouter as never);

beforeEach(() => {
  h.execute.mockReset();
});

describe('templates', () => {
  it('every built-in template is valid', () => {
    for (const t of SEQUENCE_TEMPLATES) expect(validateSteps(t.steps), t.key).toBeNull();
    expect(new Set(SEQUENCE_TEMPLATES.map((t) => t.key)).size).toBe(SEQUENCE_TEMPLATES.length);
  });
});

describe('create', () => {
  it('requires a name and valid steps before touching the database', async () => {
    expect((await req(app, 'POST', '/', { steps: [{ type: 'task', subject: 'x' }] })).status).toBe(400);
    expect((await req(app, 'POST', '/', { name: 'X', steps: [] })).status).toBe(400);
    expect((await req(app, 'POST', '/', { templateKey: 'nope' })).status).toBe(404);
    expect(h.execute).not.toHaveBeenCalled();
  });
});

describe('enroll', () => {
  it('requires contactIds', async () => {
    expect((await req(app, 'POST', '/s1/enroll', {})).status).toBe(400);
  });

  it('refuses to enroll into a paused sequence', async () => {
    h.execute
      .mockResolvedValueOnce(rows([{ id: 's1', active: false, sendWindow: {} }]))
      .mockResolvedValueOnce(rows([{ type: 'email', delayDays: '0' }]));
    expect((await req(app, 'POST', '/s1/enroll', { contactIds: ['c1'] })).status).toBe(409);
  });

  it('skips opted-out, already enrolled and unreachable contacts', async () => {
    h.execute
      .mockResolvedValueOnce(rows([{ id: 's1', active: true, sendWindow: {} }]))
      .mockResolvedValueOnce(rows([{ type: 'email', delayDays: '0' }, { type: 'whatsapp', delayDays: '1' }]))
      .mockResolvedValueOnce(rows([
        { id: 'a', email: 'a@x.io', phone: '555 111 2222', doNotContact: false, enrolled: false },
        { id: 'b', email: 'b@x.io', phone: null, doNotContact: false, enrolled: false },
        { id: 'c', email: 'c@x.io', phone: '555', doNotContact: true, enrolled: false },
        { id: 'd', email: 'd@x.io', phone: '555', doNotContact: false, enrolled: true },
      ]))
      .mockResolvedValueOnce(rows([]));
    const res = await req(app, 'POST', '/s1/enroll', { contactIds: ['a', 'b', 'c', 'd', 'e'] });
    expect(res.status).toBe(201);
    const body = res.body as { enrolled: number; skipped: Array<{ contactId: string; reason: string }> };
    expect(body.enrolled).toBe(1);
    expect(Object.fromEntries(body.skipped.map((s) => [s.contactId, s.reason]))).toEqual({
      b: 'missing_phone', c: 'do_not_contact', d: 'already_enrolled', e: 'not_found',
    });
    const insert = sqlOf(h.execute.mock.calls[3]![0]);
    expect(insert).toContain(TENANT_ID);
    expect(insert).toContain('\\"contactId\\":\\"a\\"');
    expect(insert).not.toContain('\\"contactId\\":\\"b\\"');
  });
});

describe('enrollment controls', () => {
  it('rejects unknown actions', async () => {
    expect((await req(app, 'POST', '/enrollments/e1/explode')).status).toBe(400);
  });

  it('scopes control updates to the tenant', async () => {
    h.execute.mockResolvedValueOnce(rows([]));
    expect((await req(app, 'POST', '/enrollments/e1/pause')).status).toBe(404);
    expect(sqlOf(h.execute.mock.calls[0]![0])).toContain(TENANT_ID);
  });
});
