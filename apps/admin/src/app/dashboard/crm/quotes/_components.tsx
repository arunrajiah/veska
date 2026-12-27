'use client';

import { useCallback, useEffect, useMemo, useState, useTransition } from 'react';
import { FileText, Plus, Trash2, Send, Copy, CopyPlus, ExternalLink } from 'lucide-react';
import { apiRequest, apiUrl } from '@/lib/api-client';

interface Item { productId?: string | null; description: string; quantity: number; unitPrice: number; discountPct: number; taxRate: number; recurring?: string | null }
interface Quote {
  id: string; number: string; title?: string; status: string; currency: string; total: number; subtotal: number;
  discountTotal: number; taxTotal: number; discountPct: number; dealTitle?: string; contactName?: string; companyName?: string;
  validUntil?: string; createdAt: string; publicUrl?: string; items?: Item[];
}
interface Product { id: string; name: string; sku?: string; unitPrice: number }
interface TaxRate { id: string; name: string; rate: number; isDefault: boolean }
interface DealRec { id: string; data: { name: string; company_name?: string; value: number; status: string } }

const STATUS: Record<string, string> = {
  draft: 'bg-gray-100 text-gray-600', sent: 'bg-blue-100 text-blue-700', viewed: 'bg-indigo-100 text-indigo-700',
  accepted: 'bg-green-100 text-green-700', declined: 'bg-red-100 text-red-700',
};

const fmt = (n: number, cur = 'USD') => {
  try { return new Intl.NumberFormat('en-US', { style: 'currency', currency: cur }).format(n); } catch { return `${cur} ${n.toFixed(2)}`; }
};
const round = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

async function getJson<T>(path: string, fallback: T): Promise<T> {
  try {
    const r = await apiRequest(path, { cache: 'no-store' });
    return r.ok ? ((await r.json()) as T) : fallback;
  } catch {
    return fallback;
  }
}

/** Mirrors the API's quote math so the builder shows exactly what will be saved. */
function totals(items: Item[], discountPct: number) {
  const qd = discountPct / 100;
  const lines = items.map((i) => round(i.quantity * i.unitPrice * (1 - i.discountPct / 100)));
  const subtotal = round(lines.reduce((a, b) => a + b, 0));
  const discount = round(subtotal * qd);
  const tax = round(items.reduce((s, i, k) => s + round(lines[k]! * (1 - qd) * i.taxRate), 0));
  return { lines, subtotal, discount, tax, total: round(subtotal - discount + tax) };
}

export function Quotes() {
  const [quotes, setQuotes] = useState<Quote[]>([]);
  const [deals, setDeals] = useState<DealRec[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [taxRates, setTaxRates] = useState<TaxRate[]>([]);
  const [building, setBuilding] = useState(false);
  const [dealId, setDealId] = useState('');
  const [items, setItems] = useState<Item[]>([]);
  const [discountPct, setDiscountPct] = useState(0);
  const [validUntil, setValidUntil] = useState('');
  const [terms, setTerms] = useState('');
  const [message, setMessage] = useState<string | null>(null);
  const [pending, start] = useTransition();

  const defaultTax = taxRates.find((t) => t.isDefault)?.rate ?? 0;
  const blank = useCallback((): Item => ({ description: '', quantity: 1, unitPrice: 0, discountPct: 0, taxRate: defaultTax }), [defaultTax]);

  const load = useCallback(async () => {
    const [q, d, cat] = await Promise.all([
      getJson<Quote[]>('/crm-quotes', []),
      getJson<DealRec[]>('/crm/deals?status=open&limit=200', []),
      getJson<{ products: Product[]; taxRates: TaxRate[] }>('/crm-quotes/catalog', { products: [], taxRates: [] }),
    ]);
    setQuotes(q); setDeals(d); setProducts(cat.products); setTaxRates(cat.taxRates);
  }, []);
  useEffect(() => { void load(); }, [load]);

  const t = useMemo(() => totals(items, discountPct), [items, discountPct]);
  const set = (i: number, patch: Partial<Item>) => setItems(items.map((it, j) => (j === i ? { ...it, ...patch } : it)));

  const call = (fn: () => Promise<Response>, done: (r: Response) => Promise<void> | void) =>
    start(async () => {
      const r = await fn();
      if (!r.ok) {
        setMessage(((await r.json().catch(() => ({}))) as { error?: string }).error ?? `Request failed (${r.status})`);
        return;
      }
      await done(r);
    });

  const save = () =>
    call(() => apiRequest('/crm-quotes', {
      method: 'POST',
      body: JSON.stringify({ dealId, items, discountPct, validUntil: validUntil || undefined, terms: terms || undefined }),
    }), async (r) => {
      const q = (await r.json()) as Quote;
      setMessage(`Created ${q.number} for ${fmt(q.total, q.currency)}`);
      setBuilding(false); setItems([]); setDiscountPct(0); setTerms('');
      await load();
    });

  const copyLink = async (id: string) => {
    const q = await getJson<Quote | null>(`/crm-quotes/${id}`, null);
    if (q?.publicUrl) { await navigator.clipboard?.writeText(q.publicUrl); setMessage('Customer link copied'); }
  };

  return (
    <div className="space-y-6">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2 text-2xl font-bold text-gray-900"><FileText className="h-6 w-6 text-indigo-600" />Quotes</h1>
          <p className="text-sm text-gray-500">Build priced quotes on deals. Customers accept online with a typed signature, which wins the deal and drafts the invoice.</p>
        </div>
        <button onClick={() => { setBuilding((v) => !v); if (!items.length) setItems([blank()]); }} className="flex items-center gap-1 rounded-md bg-indigo-600 px-3 py-2 text-sm font-medium text-white hover:bg-indigo-700"><Plus className="h-4 w-4" />New quote</button>
      </header>
      {message && <p role="status" className="rounded-md bg-indigo-50 px-3 py-2 text-sm text-indigo-700">{message}</p>}

      {building && (
        <section className="space-y-4 rounded-xl border border-gray-200 bg-white p-5">
          <div className="grid gap-3 sm:grid-cols-3">
            <label className="text-sm text-gray-600 sm:col-span-2">Deal
              <select value={dealId} onChange={(e) => setDealId(e.target.value)} className="mt-1 w-full rounded border border-gray-300 px-2 py-1.5 text-sm">
                <option value="">Choose a deal</option>
                {deals.map((d) => <option key={d.id} value={d.id}>{d.data.name}{d.data.company_name ? ` (${d.data.company_name})` : ''}</option>)}
              </select>
            </label>
            <label className="text-sm text-gray-600">Valid until
              <input type="date" value={validUntil} onChange={(e) => setValidUntil(e.target.value)} className="mt-1 w-full rounded border border-gray-300 px-2 py-1.5 text-sm" />
            </label>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full min-w-[720px] text-sm">
              <thead className="text-left text-xs text-gray-500"><tr><th className="py-1">Item</th><th>Qty</th><th>Unit price</th><th>Disc. %</th><th>Tax</th><th className="text-right">Amount</th><th /></tr></thead>
              <tbody>
                {items.map((it, i) => (
                  <tr key={i} className="align-top">
                    <td className="py-1 pr-2">
                      <input list="veska-products" aria-label={`Item ${i + 1} description`} value={it.description} placeholder="Product or service"
                        onChange={(e) => {
                          const p = products.find((x) => x.name === e.target.value);
                          set(i, p ? { description: p.name, productId: p.id, unitPrice: p.unitPrice } : { description: e.target.value, productId: null });
                        }} className="w-full rounded border border-gray-300 px-2 py-1" />
                    </td>
                    <td className="pr-2"><input aria-label={`Item ${i + 1} quantity`} type="number" min={0} step="any" value={it.quantity} onChange={(e) => set(i, { quantity: Number(e.target.value) })} className="w-20 rounded border border-gray-300 px-2 py-1" /></td>
                    <td className="pr-2"><input aria-label={`Item ${i + 1} unit price`} type="number" min={0} step="0.01" value={it.unitPrice} onChange={(e) => set(i, { unitPrice: Number(e.target.value) })} className="w-28 rounded border border-gray-300 px-2 py-1" /></td>
                    <td className="pr-2"><input aria-label={`Item ${i + 1} discount`} type="number" min={0} max={100} value={it.discountPct} onChange={(e) => set(i, { discountPct: Number(e.target.value) })} className="w-16 rounded border border-gray-300 px-2 py-1" /></td>
                    <td className="pr-2">
                      <select aria-label={`Item ${i + 1} tax`} value={it.taxRate} onChange={(e) => set(i, { taxRate: Number(e.target.value) })} className="rounded border border-gray-300 px-1 py-1">
                        <option value={0}>None</option>
                        {taxRates.map((tr) => <option key={tr.id} value={tr.rate}>{tr.name} ({round(tr.rate * 100)}%)</option>)}
                      </select>
                    </td>
                    <td className="pt-1.5 text-right tabular-nums">{fmt(t.lines[i] ?? 0)}</td>
                    <td><button aria-label={`Remove item ${i + 1}`} onClick={() => setItems(items.filter((_, j) => j !== i))} className="ml-1 rounded p-1 text-gray-400 hover:text-red-600"><Trash2 className="h-4 w-4" /></button></td>
                  </tr>
                ))}
              </tbody>
            </table>
            <datalist id="veska-products">{products.map((p) => <option key={p.id} value={p.name}>{p.sku}</option>)}</datalist>
          </div>
          <button onClick={() => setItems([...items, blank()])} className="flex items-center gap-1 text-sm font-medium text-indigo-600"><Plus className="h-4 w-4" />Add line</button>

          <div className="flex flex-wrap items-start justify-between gap-4 border-t border-gray-100 pt-4">
            <label className="w-full max-w-md text-sm text-gray-600">Terms (shown to the customer)
              <textarea value={terms} onChange={(e) => setTerms(e.target.value)} rows={3} placeholder="e.g. Payment due within 30 days of invoice." className="mt-1 w-full rounded border border-gray-300 px-2 py-1.5" />
            </label>
            <dl className="min-w-[240px] space-y-1 text-sm">
              <div className="flex justify-between"><dt className="text-gray-500">Subtotal</dt><dd className="tabular-nums">{fmt(t.subtotal)}</dd></div>
              <div className="flex items-center justify-between gap-2"><dt className="text-gray-500">Discount <input aria-label="Quote discount percent" type="number" min={0} max={100} value={discountPct} onChange={(e) => setDiscountPct(Number(e.target.value))} className="w-14 rounded border border-gray-300 px-1" />%</dt><dd className="tabular-nums">-{fmt(t.discount)}</dd></div>
              <div className="flex justify-between"><dt className="text-gray-500">Tax</dt><dd className="tabular-nums">{fmt(t.tax)}</dd></div>
              <div className="flex justify-between border-t border-gray-200 pt-1 font-semibold"><dt>Total</dt><dd className="tabular-nums">{fmt(t.total)}</dd></div>
              <button disabled={pending || !dealId || !items.length || items.some((i) => !i.description.trim())} onClick={save} className="mt-2 w-full rounded-md bg-indigo-600 px-3 py-2 text-sm font-medium text-white disabled:opacity-50">Save draft</button>
            </dl>
          </div>
        </section>
      )}

      <section className="overflow-x-auto rounded-xl border border-gray-200 bg-white">
        {!quotes.length ? <p className="p-5 text-sm text-gray-500">No quotes yet.</p> : (
          <table className="w-full min-w-[720px] text-sm">
            <thead className="border-b border-gray-100 text-left text-xs text-gray-500"><tr><th className="p-3">Quote</th><th>Customer</th><th>Status</th><th className="text-right">Total</th><th className="p-3 text-right">Actions</th></tr></thead>
            <tbody className="divide-y divide-gray-100">
              {quotes.map((q) => (
                <tr key={q.id}>
                  <td className="p-3"><p className="font-medium text-gray-900">{q.number}</p><p className="text-xs text-gray-500">{q.dealTitle ?? q.title}</p></td>
                  <td>{q.companyName ?? q.contactName}</td>
                  <td><span className={`rounded-full px-2 py-0.5 text-xs ${STATUS[q.status] ?? ''}`}>{q.status}</span></td>
                  <td className="text-right tabular-nums">{fmt(q.total, q.currency)}</td>
                  <td className="p-3">
                    <span className="flex justify-end gap-1">
                      {q.status !== 'accepted' && q.status !== 'declined' && (
                        <button title="Email to customer" aria-label={`Send ${q.number}`} disabled={pending} onClick={() => call(() => apiRequest(`/crm-quotes/${q.id}/send`, { method: 'POST' }), async () => { setMessage(`${q.number} sent`); await load(); })} className="rounded p-1.5 hover:bg-gray-100"><Send className="h-4 w-4" /></button>
                      )}
                      <button title="Copy customer link" aria-label={`Copy link for ${q.number}`} onClick={() => copyLink(q.id)} className="rounded p-1.5 hover:bg-gray-100"><Copy className="h-4 w-4" /></button>
                      <button title="Open customer view" aria-label={`Open ${q.number}`} onClick={async () => { const full = await getJson<Quote | null>(`/crm-quotes/${q.id}`, null); if (full?.publicUrl) window.open(full.publicUrl, '_blank', 'noopener'); }} className="rounded p-1.5 hover:bg-gray-100"><ExternalLink className="h-4 w-4" /></button>
                      <a title="Open PDF" aria-label={`PDF of ${q.number}`} href={apiUrl(`/crm-quotes/${q.id}/pdf`)} target="_blank" rel="noopener" className="rounded p-1.5 hover:bg-gray-100"><FileText className="h-4 w-4" /></a>
                      <button title="Duplicate as new revision" aria-label={`Duplicate ${q.number}`} disabled={pending} onClick={() => call(() => apiRequest(`/crm-quotes/${q.id}/duplicate`, { method: 'POST' }), async (r) => { setMessage(`Created ${((await r.json()) as Quote).number}`); await load(); })} className="rounded p-1.5 hover:bg-gray-100"><CopyPlus className="h-4 w-4" /></button>
                      {q.status === 'draft' && (
                        <button title="Delete draft" aria-label={`Delete ${q.number}`} disabled={pending} onClick={() => call(() => apiRequest(`/crm-quotes/${q.id}`, { method: 'DELETE' }), load)} className="rounded p-1.5 text-red-600 hover:bg-red-50"><Trash2 className="h-4 w-4" /></button>
                      )}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
    </div>
  );
}
