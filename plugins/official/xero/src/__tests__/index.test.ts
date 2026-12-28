import { afterEach, describe, expect, it, vi } from 'vitest';
import { onConnect, onContactCreated, onInvoicePaid } from '../index.js';

type Ctx = Parameters<typeof onContactCreated>[1];
const makeCtx = (config: Record<string, string> = {}) => {
  const stored: Record<string, unknown> = {};
  return {
    tenantId: 't1', pluginId: 'com.veska.xero', config: { accessToken: 'tok', organisationId: 'org', ...config },
    entities: { findOne: vi.fn(async () => null) },
    storage: { get: async (k: string) => stored[k] ?? null, set: async (k: string, v: unknown) => { stored[k] = v; } },
    audit: { log: vi.fn() },
  } as unknown as Ctx;
};
const answer = (body: unknown, status = 200) => {
  const mock = vi.fn(async (_url: string, _init?: RequestInit) => new Response(JSON.stringify(body), { status }));
  vi.stubGlobal('fetch', mock);
  return mock;
};
afterEach(() => vi.unstubAllGlobals());

describe('xero', () => {
  it('finds the organisation after sign-in', async () => {
    answer([{ tenantId: 'o1', tenantName: 'Acme' }]);
    expect(await onConnect({}, makeCtx())).toEqual({ organisationId: 'o1', organisationName: 'Acme' });
  });
  it('sends a contact once', async () => {
    const fetch = answer({ Contacts: [{ ContactID: 'c1' }] });
    const ctx = makeCtx();
    const input = { event: 'Contact.created', changed: [], record: { id: 'a', data: { name: 'Jo Li', email: 'jo@x.test' } } };
    expect(await onContactCreated(input, ctx)).toEqual({ xeroContactId: 'c1' });
    await onContactCreated(input, ctx);
    expect(fetch).toHaveBeenCalledTimes(1);
  });
  it('does not export vendor bills', async () => {
    const fetch = answer({});
    await onInvoicePaid({ event: 'Invoice.paid', changed: [], record: { id: 'i', data: { vendorId: 'v', total: 5 } } }, makeCtx());
    expect(fetch).not.toHaveBeenCalled();
  });
  it('fails loudly so the run is tried again', async () => {
    answer({ Message: 'no' }, 500);
    await expect(onContactCreated({ event: 'Contact.created', changed: [], record: { id: 'a', data: { name: 'Jo' } } }, makeCtx())).rejects.toThrow('500');
  });
});
