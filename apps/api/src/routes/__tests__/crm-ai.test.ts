import { describe, it, expect, beforeEach, vi } from 'vitest';

const h = vi.hoisted(() => ({ execute: vi.fn() }));
vi.mock('../../shared.js', async () => {
  const { sharedModuleMock } = await import('./_harness.js');
  return {
    ...sharedModuleMock(h.execute),
    sharedLlm: { name: 'fake', complete: vi.fn(async () => { throw new Error('no key'); }) },
  };
});
vi.mock('../../workers/email-worker.js', () => ({ sendEmail: vi.fn(async () => 'sent') }));

import { mountRouter, req, rows, TENANT_ID } from './_harness.js';
import { crmAiRouter } from '../crm-ai.js';
import { notifyEvent } from '../../lib/notify.js';

const app = mountRouter(crmAiRouter as never);

beforeEach(() => {
  h.execute.mockReset();
  h.execute.mockResolvedValue(rows([]));
});

describe('AI endpoints', () => {
  it('require a contact or deal', async () => {
    expect((await req(app, 'POST', '/draft-email', {})).status).toBe(400);
    expect((await req(app, 'POST', '/summarize', {})).status).toBe(400);
  });

  it('reject too-short meeting notes before calling the model', async () => {
    expect((await req(app, 'POST', '/meeting-notes', { dealId: 'd1', notes: 'hi' })).status).toBe(400);
    expect(h.execute).not.toHaveBeenCalled();
  });

  it('404 for records outside the tenant', async () => {
    expect((await req(app, 'POST', '/summarize', { dealId: 'other' })).status).toBe(404);
  });

  it('return 503 with a clear message when the AI provider fails', async () => {
    h.execute.mockResolvedValueOnce(rows([{ id: 'c1', name: 'Ana' }])); // contact
    const res = await req(app, 'POST', '/draft-email', { contactId: 'c1' });
    expect(res.status).toBe(503);
    expect(res.text).toContain('AI provider is not available');
  });
});

describe('assignment rules', () => {
  it('validates before writing', async () => {
    expect((await req(app, 'POST', '/assignment-rules', { name: 'x', ownerIds: [] })).status).toBe(400);
    expect((await req(app, 'POST', '/assignment-rules', { name: 'x', ownerIds: ['u'], conditions: [{ field: 'x', op: 'in', value: [1] }] })).status).toBe(400);
    expect(h.execute).not.toHaveBeenCalled();
  });

  it('exposes the rule schema', async () => {
    const r = await req(app, 'GET', '/assignment-rules/schema');
    expect((r.body as { fields: string[] }).fields).toContain('country');
  });
});

describe('notifyEvent', () => {
  it('rejects non-Slack URLs on Slack channels and signs webhooks', async () => {
    h.execute.mockResolvedValueOnce(rows([
      { id: 'a', type: 'slack', config: { webhookUrl: 'https://evil.example/x' } },
      { id: 'b', type: 'webhook', config: { url: 'https://hooks.example/x', webhookSecret: 'k' } },
    ]));
    const sent: Array<{ url: string; headers: Record<string, string> }> = [];
    const r = await notifyEvent(TENANT_ID, 'crm.hot_lead', { title: 'T', text: 'x' }, async (url, _b, headers = {}) => { sent.push({ url, headers }); });
    expect(r.delivered).toEqual([
      expect.objectContaining({ channelId: 'a', ok: false }),
      expect.objectContaining({ channelId: 'b', ok: true }),
    ]);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.headers['X-Veska-Signature']).toMatch(/^sha256=[0-9a-f]{64}$/);
  });
});
