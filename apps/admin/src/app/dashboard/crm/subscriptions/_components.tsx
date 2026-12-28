'use client';

import { useCallback, useEffect, useState } from 'react';
import { Repeat } from 'lucide-react';
import { button, request } from '../campaigns/_shared';
import { Editor, List, type Start } from './_list';
import { Health } from './_health';
import { EVERY, money, type Interval } from './_shared';

interface Month { month: string; mrr: number; new: number; expansion: number; contraction: number; churn: number }
interface Figures { currency: string; mixed: boolean; mrr: number; arr: number; customers: number; average: number; churn30: number | null; lost30: number; retention12: number | null; months: Month[] }
interface Line { quoteItemId: string; number: string; customer: string | null; contactId: string | null; companyId: string | null; name: string; quantity: number; unitPrice: number; currency: string; interval: Interval; startOn: string; firstInvoiceOn: string }

export function Subscriptions() {
  const [tab, setTab] = useState<'revenue' | 'list' | 'health'>('revenue');
  return (
    <div className="space-y-5">
      <div>
        <h1 className="flex items-center gap-2 text-xl font-semibold text-gray-900"><Repeat className="h-5 w-5 text-indigo-600" /> Subscriptions</h1>
        <p className="text-sm text-gray-500">What customers pay you regularly, when it renews, and who may be about to leave.</p>
      </div>
      <div className="flex gap-1 border-b border-gray-200">
        {([['revenue', 'Revenue'], ['list', 'Subscriptions'], ['health', 'Customer health']] as const).map(([t, label]) => (
          <button key={t} type="button" aria-pressed={t === tab} onClick={() => setTab(t)} className={`-mb-px border-b-2 px-3 py-2 text-sm ${t === tab ? 'border-indigo-600 font-medium text-gray-900' : 'border-transparent text-gray-500 hover:text-gray-900'}`}>{label}</button>
        ))}
      </div>
      {tab === 'revenue' ? <Revenue onList={() => setTab('list')} /> : tab === 'list' ? <List /> : <Health />}
    </div>
  );
}

function Revenue({ onList }: { onList: () => void }) {
  const [f, setF] = useState<Figures | null>(null);
  const [lines, setLines] = useState<Line[]>([]);
  const [draft, setDraft] = useState<Start | null>(null);
  const [note, setNote] = useState('');
  const load = useCallback(async () => {
    const [a, b] = await Promise.all([request<Figures>('/crm-subscriptions/overview'), request<{ lines: Line[] }>('/crm-subscriptions/from-quotes')]);
    if (a.data) setF(a.data);
    else setNote(a.error!);
    setLines(b.data?.lines ?? []);
  }, []);
  useEffect(() => { void load(); }, [load]);
  if (draft) return <Editor start={draft} onDone={() => { setDraft(null); void load(); }} />;
  if (!f) return <p className="text-sm text-gray-500">{note || 'Loading...'}</p>;
  const tiles: Array<[string, string, string]> = [
    ['Monthly recurring revenue', money(f.mrr, f.currency, true), `${money(f.arr, f.currency, true)} a year`],
    ['Paying customers', String(f.customers), f.customers ? `${money(f.average, f.currency, true)} a month on average` : ''],
    ['Customers lost, 30 days', f.churn30 === null ? 'No data yet' : `${f.churn30}%`, f.churn30 === null ? '' : `${f.lost30} customer${f.lost30 === 1 ? '' : 's'}`],
    ['Revenue kept, 12 months', f.retention12 === null ? 'No data yet' : `${f.retention12}%`, 'From customers you had a year ago'],
  ];
  return (
    <div className="space-y-4 text-sm">
      {lines.length > 0 && (
        <section className="rounded-xl border border-gray-200 bg-white p-4">
          <h2 className="font-medium text-gray-900">Accepted quotes without a subscription</h2>
          <ul className="mt-2 divide-y divide-gray-100">
            {lines.map((l) => (
              <li key={l.quoteItemId} className="flex flex-wrap items-center gap-3 py-2">
                <span className="min-w-0 flex-1"><span className="block truncate text-gray-900">{l.customer}: {l.name}</span><span className="text-gray-500">{l.number}, {money(l.quantity * l.unitPrice, l.currency)} per {EVERY[l.interval]}</span></span>
                <button type="button" className={button} onClick={() => setDraft({ ...l, customer: l.customer, billing: true })}>Create subscription</button>
              </li>
            ))}
          </ul>
        </section>
      )}
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {tiles.map(([label, value, sub]) => <div key={label} className="rounded-xl border border-gray-200 bg-white p-4"><p className="text-gray-500">{label}</p><p className="text-2xl font-semibold text-gray-900">{value}</p><p className="text-xs text-gray-500">{sub}</p></div>)}
      </div>
      {f.months.every((m) => !m.mrr && !m.churn) ? (
        <p className="rounded-xl border border-gray-200 bg-white px-5 py-10 text-center text-gray-500">No subscriptions yet. <button type="button" className="text-indigo-600 underline" onClick={onList}>Add the first one</button>. Use the real start date for existing customers, and the history fills in.</p>
      ) : <Chart f={f} />}
      {f.mixed && <p className="text-xs text-gray-500">Several currencies, shown in {f.currency} at today&apos;s exchange rates.</p>}
    </div>
  );
}

const monthName = (m: string, style: 'short' | 'long' = 'short') => new Date(`${m}-01T00:00:00Z`).toLocaleDateString(undefined, { timeZone: 'UTC', month: style, ...(style === 'long' ? { year: 'numeric' } : {}) });

function Chart({ f }: { f: Figures }) {
  const [hover, setHover] = useState<number | null>(null);
  const highest = Math.max(...f.months.map((m) => m.mrr), 1);
  // A round top line, so the grid carries readable numbers.
  const unit = 10 ** Math.floor(Math.log10(highest));
  const top = Math.ceil(highest / unit / 0.5) * 0.5 * unit;
  const short = (n: number) => money(n, f.currency, true);
  return (
    <section className="rounded-xl border border-gray-200 bg-white p-5">
      <h2 className="font-medium text-gray-900">Monthly recurring revenue</h2>
      <div className="relative ml-16 mt-6 h-48" onMouseLeave={() => setHover(null)}>
        {[1, 0.5, 0].map((p) => (
          <div key={p} className={`absolute inset-x-0 border-t ${p ? 'border-gray-100' : 'border-gray-300'}`} style={{ bottom: `${p * 100}%` }}><span className="absolute -left-16 -top-2 w-14 text-right text-xs tabular-nums text-gray-500">{short(p * top)}</span></div>
        ))}
        <div className="absolute inset-0 flex">
          {f.months.map((m, i) => (
            <button key={m.month} type="button" aria-label={`${monthName(m.month, 'long')}: ${money(m.mrr, f.currency)}`} onMouseEnter={() => setHover(i)} onFocus={() => setHover(i)} onBlur={() => setHover(null)} className="relative flex h-full flex-1 cursor-default items-end justify-center">
              <span className={`w-full max-w-6 rounded-t ${hover === null || hover === i ? 'bg-indigo-500' : 'bg-indigo-500 opacity-50'}`} style={{ height: `${(m.mrr / top) * 100}%`, marginInline: 2 }} />
              {i === f.months.length - 1 && hover === null && <span className="absolute whitespace-nowrap text-xs font-medium text-gray-900" style={{ bottom: `calc(${(m.mrr / top) * 100}% + 4px)` }}>{short(m.mrr)}</span>}
              {hover === i && (
                <span className={`pointer-events-none absolute z-10 w-44 rounded-lg border border-gray-200 bg-white p-3 text-left text-xs shadow-lg ${i < 2 ? 'left-0' : i > 9 ? 'right-0' : ''}`} style={{ bottom: `${Math.min((m.mrr / top) * 100, 55)}%` }}>
                  <span className="block font-semibold text-gray-900">{money(m.mrr, f.currency)}</span><span className="block text-gray-500">{monthName(m.month, 'long')}{i === f.months.length - 1 ? ', so far' : ''}</span>
                </span>
              )}
            </button>
          ))}
        </div>
      </div>
      <div className="ml-16 mt-2 flex text-center text-xs text-gray-500">{f.months.map((m) => <span key={m.month} className="flex-1">{monthName(m.month)}</span>)}</div>
      <div className="mt-5 overflow-x-auto">
        <table className="w-full text-right tabular-nums">
          <thead className="text-xs text-gray-500"><tr>{['Month', 'New customers', 'Growth', 'Reduced', 'Lost', 'Total'].map((h, i) => <th key={h} className={`py-2 font-medium ${i ? 'pl-3' : 'text-left'}`}>{h}</th>)}</tr></thead>
          <tbody className="divide-y divide-gray-100 text-gray-700">
            {[...f.months].reverse().map((m) => (
              <tr key={m.month}><td className="py-2 text-left">{monthName(m.month, 'long')}</td>{[m.new, m.expansion, -m.contraction, -m.churn].map((n, i) => <td key={i} className="py-2 pl-3">{n ? `${n > 0 ? '+' : ''}${short(n)}` : ''}</td>)}<td className="py-2 pl-3 font-medium text-gray-900">{short(m.mrr)}</td></tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
