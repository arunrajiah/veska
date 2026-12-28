import { describe, expect, it, vi } from 'vitest';
import type { VeskaPluginContext } from '@veska/sdk';
import { onCustomerCreated, onOrderCreated, onOrderPaid } from '../index.js';

function makeCtx(stored: Record<string, unknown> = {}, invoice: Record<string, unknown> = { status: 'sent' }) {
  const entities = {
    find: vi.fn(async () => [] as unknown[]),
    findOne: vi.fn(async () => ({ id: 'inv', data: invoice })),
    create: vi.fn(async (_m: { entityType: string; data: Record<string, unknown> }) => ({ id: 'new-id' })),
    update: vi.fn(async () => undefined),
    delete: vi.fn(),
  };
  const storage = { get: vi.fn(async (k: string) => stored[k] ?? null), set: vi.fn(async (k: string, v: unknown) => { stored[k] = v; }) };
  const ctx = { tenantId: 't1', pluginId: 'com.veska.shopify', config: {}, entities, storage, audit: { log: vi.fn() } } as unknown as VeskaPluginContext;
  return { ctx, entities, stored };
}

const order = { id: 9, name: '#1001', currency: 'eur', total_price: '50.00', customer: { id: 1, email: 'jo@shop.test', first_name: 'Jo', last_name: 'Li' } };

describe('shopify', () => {
  it('skips customers without an email address', async () => {
    const { ctx, entities } = makeCtx();
    await onCustomerCreated({ event: 'customers/create', payload: { id: 1 } }, ctx);
    expect(entities.create).not.toHaveBeenCalled();
  });
  it('creates the contact and the invoice, and remembers the order', async () => {
    const { ctx, entities, stored } = makeCtx();
    await onOrderCreated({ event: 'orders/create', payload: order }, ctx);
    expect(entities.create.mock.calls.map(([m]) => [m.entityType, m.data['name'] ?? m.data['number']])).toEqual([['Contact', 'Jo Li'], ['Invoice', '#1001']]);
    expect(stored['order:9']).toBe('new-id');
  });
  it('marks a known order paid, and imports an unknown one as paid', async () => {
    const known = makeCtx({ 'order:9': 'inv' });
    await onOrderPaid({ event: 'orders/paid', payload: order }, known.ctx);
    expect(known.entities.update).toHaveBeenCalledWith('Invoice', 'inv', expect.objectContaining({ status: 'paid', amount_paid: 50 }));
    const unknown = makeCtx();
    await onOrderPaid({ event: 'orders/paid', payload: order }, unknown.ctx);
    expect(unknown.entities.create).toHaveBeenLastCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: 'paid' }) }));
  });
});
