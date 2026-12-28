import { execFileSync } from 'node:child_process';
import { createHmac } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { PluginRuntime, type PluginRunContext } from '@veska/core';
import { PluginManifestSchema } from '@veska/sdk';
import { describe, expect, it } from 'vitest';
import { BUNDLED } from '../../plugins/bundled.generated.js';
import { allows, eventNames, hostAllowed, readInbound, readState, retryDelay, signState, verifyInbound } from '../plugin-rules.js';

describe('plugin rules', () => {
  it('names events after the change and the new status', () => {
    expect(eventNames('Invoice', 'updated', { status: 'paid' }, ['status'])).toEqual(['Invoice.updated', 'Invoice.paid']);
    expect(eventNames('Invoice', 'updated', { status: 'paid' }, ['notes'])).toEqual(['Invoice.updated']);
  });
  it('checks capabilities', () => {
    const m = { capabilitiesRequired: ['contact.read', 'audit.*'] };
    expect([allows(m, 'contact.read'), allows(m, 'contact.create'), allows(m, 'audit.log')]).toEqual([true, false, true]);
  });
  it('only lets listed hosts through', () => {
    const m = { networkWhitelist: ['api.xero.com', '*.myshopify.com'] };
    for (const u of ['https://api.xero.com/x', 'https://a.myshopify.com/']) expect(hostAllowed(m, u), u).toBe(true);
    for (const u of ['http://api.xero.com/', 'https://api.xero.com.evil.test/', 'https://api.xero.com@evil.test/', 'https://evilmyshopify.com/', 'https://api.xero.com:8443/', 'x']) {
      expect(hostAllowed(m, u), u).toBe(false);
    }
  });
  it('verifies Stripe signatures and refuses old ones', () => {
    const now = 1_800_000_000_000;
    const sig = (t: number) => `t=${t},v1=${createHmac('sha256', 's').update(`${t}.{}`).digest('hex')}`;
    const check = (h: string, secret = 's') => verifyInbound('stripe', secret, () => h, '{}', now);
    expect(check(sig(now / 1000))).toBe(true);
    expect(check(sig(now / 1000 - 600))).toBe(false);
    expect(check(sig(now / 1000), 'other')).toBe(false);
    expect(check('')).toBe(false);
    expect(verifyInbound('stripe', '', () => sig(now / 1000), '{}', now)).toBe(false);
  });
  it('verifies Shopify signatures', () => {
    const mac = createHmac('sha256', 's').update('{"id":1}').digest('base64');
    expect(verifyInbound('shopify', 's', () => mac, '{"id":1}')).toBe(true);
    expect(verifyInbound('shopify', 's', () => mac, '{"id":2}')).toBe(false);
    expect(readInbound('shopify', (n) => ({ 'x-shopify-topic': 'orders/paid', 'x-shopify-webhook-id': 'w1' })[n], '{"id":1}')).toEqual({ event: 'orders/paid', id: 'w1', payload: { id: 1 } });
  });
  it('signs who started a sign-in', () => {
    const s = { tenantId: 't', userId: 'u', pluginId: 'p', expires: Date.now() + 1000 };
    expect(readState(signState(s, 'k'), 'k')).toEqual(s);
    expect(readState(signState(s, 'k'), 'other')).toBeNull();
    expect(readState(signState({ ...s, expires: 1 }, 'k'), 'k')).toBeNull();
    expect(readState('junk', 'k')).toBeNull();
  });
  it('waits longer after each failure', () => expect([1, 2, 3, 4, 5].map(retryDelay)).toEqual([1, 5, 30, 120, 300]));
});

/** Runs a packed plugin in the real worker, against records and web answers held in memory. */
function world(name: string, config: Record<string, string>, answers: (url: string, body: unknown) => unknown = () => ({})) {
  const bundle = BUNDLED.map((b) => ({ manifest: PluginManifestSchema.parse(b.manifest), code: b.code })).find((b) => b.manifest.id === `com.veska.${name}`)!;
  const records: Array<{ id: string; type: string; data: Record<string, unknown> }> = [];
  const store = new Map<string, unknown>();
  const calls: Array<{ url: string; method: string; headers: Record<string, string>; body: Record<string, unknown> | null }> = [];
  const sdkHandlers: PluginRunContext['sdkHandlers'] = {
    'entities.find': async ([q]) => {
      const { entityType, filters } = q as { entityType: string; filters: Record<string, unknown> };
      return records.filter((r) => r.type === entityType && Object.entries(filters).every(([k, v]) => r.data[k] === v));
    },
    'entities.findOne': async ([type, id]) => records.find((r) => r.type === type && r.id === id) ?? null,
    'entities.create': async ([m]) => {
      const { entityType, data } = m as { entityType: string; data: Record<string, unknown> };
      records.push({ id: `r${records.length + 1}`, type: entityType, data });
      return { id: `r${records.length}` };
    },
    'entities.update': async ([, id, data]) => { Object.assign(records.find((r) => r.id === id)!.data, data); },
    'entities.delete': async () => null,
    'storage.get': async ([k]) => store.get(String(k)) ?? null,
    'storage.set': async ([k, v]) => { store.set(String(k), v); },
    'workflows.trigger': async () => null,
    'channels.send': async () => null,
    'audit.log': async () => null,
    'http.fetch': async ([url, init]) => {
      const { method = 'GET', headers = {}, body } = (init ?? {}) as { method?: string; headers?: Record<string, string>; body?: string };
      expect(hostAllowed(bundle.manifest, String(url)), String(url)).toBe(true);
      const parsed = body ? (JSON.parse(body) as Record<string, unknown>) : null;
      calls.push({ url: String(url), method, headers, body: parsed });
      const a = answers(String(url), parsed);
      return typeof a === 'number' ? { status: a, headers: {}, body: '' } : { status: 200, headers: {}, body: JSON.stringify(a) };
    },
  };
  const run = async (functionName: string, input: Record<string, unknown>) => {
    const r = await new PluginRuntime().run({ pluginCode: bundle.code, functionName, input, context: { tenantId: 't', pluginId: name, config, sdkHandlers } });
    if (!r.success) throw new Error(r.error);
    return r.result as Record<string, unknown>;
  };
  return { run, records, calls };
}

describe('official plugins', () => {
  it('are packed from the current source', () => {
    execFileSync('node', [fileURLToPath(new URL('../../../../../scripts/bundle-plugins.mjs', import.meta.url)), '--check'], { stdio: 'pipe' });
  }, 60_000);

  it('cannot see the environment or load modules', async () => {
    const context = { tenantId: 't', pluginId: 'x', config: {}, sdkHandlers: {} as PluginRunContext['sdkHandlers'] };
    const go = (pluginCode: string) => new PluginRuntime().run({ pluginCode, functionName: 'f', input: {}, context });
    expect((await go('exports.f = () => typeof process')).result).toBe('undefined');
    expect((await go('exports.f = () => require("fs")')).error).toMatch(/not allowed/);
    expect((await go('exports.g = 1')).error).toMatch(/does not export/);
  });

  it('Stripe imports a paid invoice once, with its contact', async () => {
    const w = world('stripe', {});
    const payload = { id: 'in_1', number: 'S-1', customer_email: 'a@b.test', customer_name: 'Ann', currency: 'usd', amount_paid: 1250, tax: 250, created: 1_770_000_000 };
    await w.run('onInvoicePaid', { event: 'invoice.paid', payload });
    await w.run('onInvoicePaid', { event: 'invoice.paid', payload });
    expect(w.records.map((r) => r.type)).toEqual(['Contact', 'Invoice']);
    expect(w.records[1]!.data).toMatchObject({ status: 'paid', total: 12.5, tax_total: 2.5, currency: 'USD', customer_id: 'r1' });
    const yen = world('stripe', {});
    await yen.run('onInvoicePaid', { payload: { ...payload, currency: 'jpy' } });
    expect(yen.records[1]!.data['total']).toBe(1250);
  });

  it('Shopify follows an order from open to paid', async () => {
    const w = world('shopify', {});
    const payload = { id: 1, name: '#1', email: 'a@b.test', currency: 'usd', total_price: '12.00', total_tax: '2.00', financial_status: 'pending', line_items: [{ title: 'Hat', quantity: 1, price: '10.00' }] };
    await w.run('onOrderCreated', { payload });
    expect(w.records[1]!.data).toMatchObject({ status: 'sent', total: 12, tax_total: 2 });
    await w.run('onOrderPaid', { payload });
    expect(w.records).toHaveLength(2);
    expect(w.records[1]!.data).toMatchObject({ status: 'paid', amount_paid: 12 });
    expect(await w.run('onOrderCancelled', { payload })).toHaveProperty('skipped');
  });

  const invoice = { id: 'i1', data: { number: 'INV-1', customer_id: 'r1', total: 120, tax_total: 20, currency: 'GBP', issue_date: '2026-05-01', payment_date: '2026-05-09', line_items: [{ description: 'Work', quantity: 2, unit_price: 50, tax_rate: 20 }] } };

  it('Xero exports the invoice, then its payment', async () => {
    const answers = (url: string) => (url.endsWith('Contacts') ? { Contacts: [{ ContactID: 'c' }] } : url.endsWith('Invoices') ? { Invoices: [{ InvoiceID: 'x' }] } : { Payments: [{ PaymentID: 'p' }] });
    const w = world('xero', { accessToken: 'tok', organisationId: 'org', paymentAccountCode: '090', taxType: 'OUTPUT2' }, answers);
    w.records.push({ id: 'r1', type: 'Contact', data: { name: 'Ann' } });
    await w.run('onInvoiceSent', { record: invoice });
    await w.run('onInvoicePaid', { record: invoice });
    expect(w.calls.map((c) => c.url.split('/').pop())).toEqual(['Contacts', 'Invoices', 'Payments']);
    expect(w.calls[1]!.headers['Idempotency-Key']).toBe('invoice-i1');
    expect((w.calls[1]!.body!['Invoices'] as unknown[])[0]).toMatchObject({ Status: 'AUTHORISED', LineItems: [{ Quantity: 2, UnitAmount: 50, TaxAmount: 20, TaxType: 'OUTPUT2' }] });
    expect((w.calls[2]!.body!['Payments'] as unknown[])[0]).toMatchObject({ Amount: 120, Date: '2026-05-09' });
  });

  it('Xero leaves a taxed invoice as a draft when no tax type is set', async () => {
    const w = world('xero', { accessToken: 'tok', organisationId: 'org', paymentAccountCode: '090' }, (u) => (u.endsWith('Contacts') ? { Contacts: [{ ContactID: 'c' }] } : { Invoices: [{ InvoiceID: 'x' }] }));
    expect(await w.run('onInvoicePaid', { record: invoice })).toHaveProperty('note');
    expect(w.calls).toHaveLength(2);
    expect((w.calls[1]!.body!['Invoices'] as unknown[])[0]).toMatchObject({ Status: 'DRAFT' });
  });

  it('QuickBooks exports to the chosen company, once', async () => {
    const answers = (url: string) => (url.includes('/query') ? { QueryResponse: decodeURIComponent(url).includes('from Item') ? { Item: [{ Id: '7' }] } : {} }
      : url.includes('/customer') ? { Customer: { Id: '3' } } : url.includes('/invoice') ? { Invoice: { Id: '9', TotalAmt: 120 } } : { Payment: { Id: '11' } });
    const w = world('quickbooks', { accessToken: 'tok', realmId: '42', environment: 'sandbox' }, answers);
    w.records.push({ id: 'r1', type: 'Contact', data: { name: "Ann O'Neil" } });
    await w.run('onInvoiceSent', { record: invoice });
    expect(await w.run('onInvoicePaid', { record: invoice })).toEqual({ quickbooksInvoiceId: '9', quickbooksPaymentId: '11' });
    expect(w.calls.every((c) => c.url.startsWith('https://sandbox-quickbooks.api.intuit.com/v3/company/42/'))).toBe(true);
    expect(decodeURIComponent(w.calls[0]!.url)).toContain("DisplayName = 'Ann O\\'Neil'");
    const posts = w.calls.filter((c) => c.method === 'POST');
    expect(posts).toHaveLength(3);
    expect(posts[1]!.body).toMatchObject({ CustomerRef: { value: '3' }, TxnTaxDetail: { TotalTax: 20 }, Line: [{ Amount: 100 }] });
    expect(posts[1]!.url).toContain('requestid=i-i1');
  });

  it('Google Calendar moves the event when it already exists', async () => {
    const w = world('google-calendar', { accessToken: 'tok' }, (url) => (url.endsWith('/events') ? 409 : {}));
    const record = { id: 'ab-Z9', data: { title: 'Big', value: '100.00', expectedCloseDate: '2026-12-31', status: 'open' } };
    await w.run('onDealChanged', { record, changed: ['expectedCloseDate'] });
    expect(w.calls.map((c) => c.method)).toEqual(['POST', 'PUT']);
    expect(w.calls[1]!.body).toMatchObject({ start: { date: '2026-12-31' }, end: { date: '2027-01-01' } });
    expect(await w.run('onDealChanged', { record, changed: ['notes'] })).toHaveProperty('skipped');
  });

  it('passes on what the other service said when it refuses', async () => {
    const w = world('google-calendar', { accessToken: 'tok' }, () => 403);
    await expect(w.run('onTicketChanged', { record: { id: 'a', data: { priority: 'urgent' } }, changed: ['priority'] })).rejects.toThrow('answered 403');
  });
});
