'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { ArrowLeft } from 'lucide-react';
import { button, input, main, request } from '../campaigns/_shared';
import { ContactSelect } from '../deals/_contact-select';
import { EVERY, STATUS, money, showDay, todayLocal, type Interval, type Subscription } from './_shared';

export interface Start {
  id?: string; name: string; quantity: number; unitPrice: number; currency: string; interval: Interval; startOn: string; contactId?: string | null; companyId?: string | null; customer?: string | null; quoteItemId?: string; firstInvoiceOn?: string;
  termMonths?: number | null; autoRenew?: boolean; noticeDays?: number; notes?: string | null; billing?: boolean; recurringInvoiceId?: string | null;
}
const next = (s: Subscription) => (s.status === 'canceled' ? `Ended ${showDay(s.canceledOn!)}` : s.cancelOn ? `Ends ${showDay(s.cancelOn)}` : s.status === 'upcoming' ? `Starts ${showDay(s.startOn)}` : s.renewsOn ? `${s.autoRenew ? 'Renews' : 'Ends'} ${showDay(s.renewsOn)}` : 'No end date');

export function List() {
  const [list, setList] = useState<Subscription[] | null>(null);
  const [q, setQ] = useState('');
  const [open, setOpen] = useState<string | null>(null);
  const [draft, setDraft] = useState<Start | null>(null);
  const [note, setNote] = useState('');
  const load = useCallback(async () => {
    const r = await request<{ subscriptions: Subscription[] }>(`/crm-subscriptions?q=${encodeURIComponent(q)}`);
    setList(r.data?.subscriptions ?? []);
    setNote(r.error ?? '');
  }, [q]);
  useEffect(() => { const t = setTimeout(() => void load(), 250); return () => clearTimeout(t); }, [load]);
  if (draft) return <Editor start={draft} onDone={() => { setDraft(null); void load(); }} />;
  if (open) return <One id={open} onBack={() => { setOpen(null); void load(); }} onEdit={(s) => setDraft(s)} />;
  return (
    <div className="space-y-4 text-sm">
      <div className="flex flex-wrap items-center gap-3">
        <input aria-label="Search" className="min-w-56 flex-1 rounded border border-gray-300 px-2 py-2" placeholder="Search by customer or name" value={q} onChange={(e) => setQ(e.target.value)} />
        <button type="button" className={main} onClick={() => setDraft({ name: '', quantity: 1, unitPrice: 0, currency: list?.[0]?.currency ?? 'USD', interval: 'monthly', startOn: todayLocal() })}>New subscription</button>
      </div>
      {note && <p role="alert" className="text-red-600">{note}</p>}
      {!list ? <p className="text-gray-500">Loading...</p> : !list.length ? <p className="rounded-xl border border-gray-200 bg-white px-5 py-10 text-center text-gray-500">{q ? 'Nothing found.' : 'No subscriptions yet.'}</p> : (
        <div className="overflow-x-auto rounded-xl border border-gray-200 bg-white">
          <table className="w-full text-left">
            <thead className="text-xs text-gray-500"><tr><th className="px-4 py-2 font-medium">Customer</th><th className="px-4 py-2 font-medium">Status</th><th className="px-4 py-2 text-right font-medium">Price</th><th className="px-4 py-2 font-medium">Next</th></tr></thead>
            <tbody className="divide-y divide-gray-100">
              {list.map((s) => (
                <tr key={s.id}>
                  <td className="px-4 py-3"><button type="button" className="text-left" onClick={() => setOpen(s.id)}><span className="block font-medium text-gray-900">{s.customer ?? 'Deleted customer'}</span><span className="block text-gray-500">{s.name}</span></button></td>
                  <td className="px-4 py-3"><span className={`rounded px-1.5 py-0.5 text-xs ${STATUS[s.status][1]}`}>{STATUS[s.status][0]}</span></td>
                  <td className="whitespace-nowrap px-4 py-3 text-right tabular-nums text-gray-700">{money(s.amount, s.currency)} per {EVERY[s.interval]}</td><td className="whitespace-nowrap px-4 py-3 text-gray-700">{next(s)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

export function Editor({ start, onDone }: { start: Start; onDone: () => void }) {
  const [f, setF] = useState({ ...start, quantity: String(start.quantity), unitPrice: start.unitPrice ? String(start.unitPrice) : '', termMonths: start.termMonths ? String(start.termMonths) : '', autoRenew: start.autoRenew ?? true, noticeDays: String(start.noticeDays ?? 30), notes: start.notes ?? '', billing: start.billing ?? false, contactId: start.contactId ?? '' });
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const amount = Number(f.quantity) * Number(f.unitPrice);
  const save = async () => {
    setBusy(true);
    const terms = { name: f.name, quantity: Number(f.quantity), unitPrice: Number(f.unitPrice), interval: f.interval, termMonths: f.termMonths ? Number(f.termMonths) : null, autoRenew: f.autoRenew, noticeDays: Number(f.noticeDays), notes: f.notes || null };
    const r = f.id ? await request(`/crm-subscriptions/${f.id}`, 'PUT', terms) : await request('/crm-subscriptions', 'POST', {
      ...terms, currency: f.currency.toUpperCase(), startOn: f.startOn, billing: f.billing, contactId: f.contactId || null, companyId: f.companyId ?? null, quoteItemId: f.quoteItemId ?? null, firstInvoiceOn: f.firstInvoiceOn || null,
    });
    setBusy(false);
    if (r.error) setNote(r.error);
    else onDone();
  };
  return (
    <form className="max-w-2xl space-y-4 rounded-xl border border-gray-200 bg-white p-5 text-sm" onSubmit={(e) => { e.preventDefault(); void save(); }}>
      {start.customer !== undefined ? <p className="font-medium text-gray-900">{start.customer}</p> : <div><ContactSelect value={f.contactId} onChange={(id: string) => setF({ ...f, contactId: id })} /></div>}
      <label className="block">What they pay for<input required className={input} maxLength={200} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="Maintenance plan, membership, licence" /></label>
      <div className="grid gap-3 sm:grid-cols-4">
        <label>Quantity<input required type="number" min="0.001" step="any" className={input} value={f.quantity} onChange={(e) => setF({ ...f, quantity: e.target.value })} /></label>
        <label>Price each<input required type="number" min="0" step="0.01" className={input} value={f.unitPrice} onChange={(e) => setF({ ...f, unitPrice: e.target.value })} /></label>
        <label>Currency<input required disabled={!!f.id} pattern="[A-Za-z]{3}" maxLength={3} className={`${input} uppercase`} value={f.currency} onChange={(e) => setF({ ...f, currency: e.target.value })} /></label>
        <label>Every<select className={input} value={f.interval} onChange={(e) => setF({ ...f, interval: e.target.value as Interval })}>{Object.entries(EVERY).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
      </div>
      {amount > 0 && f.quantity !== '1' && /^[A-Za-z]{3}$/.test(f.currency) && <p className="text-gray-500">{money(amount, f.currency.toUpperCase())} per {EVERY[f.interval]}</p>}
      {f.id && <p className="text-gray-500">A new price counts from today and from the next invoice.</p>}
      <div className="grid gap-3 sm:grid-cols-3">
        {!f.id && <label>Started on<input required type="date" className={input} value={f.startOn} onChange={(e) => setF({ ...f, startOn: e.target.value })} /></label>}
        <label>Term in months<input type="number" min="1" max="120" className={input} value={f.termMonths} onChange={(e) => setF({ ...f, termMonths: e.target.value })} placeholder="Open ended" /></label>
        {f.termMonths && <label>Remind days before<input required type="number" min="0" max="365" className={input} value={f.noticeDays} onChange={(e) => setF({ ...f, noticeDays: e.target.value })} /></label>}
      </div>
      {f.termMonths && <label className="flex items-center gap-2"><input type="checkbox" checked={f.autoRenew} onChange={(e) => setF({ ...f, autoRenew: e.target.checked })} /> Renew automatically. Without this, it ends with the term.</label>}
      {!f.id && <label className="flex items-start gap-2"><input type="checkbox" className="mt-1" checked={f.billing} onChange={(e) => setF({ ...f, billing: e.target.checked })} /><span>Create a draft invoice each {EVERY[f.interval]}{f.billing && f.firstInvoiceOn ? `, first on ${showDay(f.firstInvoiceOn)}` : ''}<span className="block text-gray-500">You check it, add tax and send it under Finance.</span></span></label>}
      <label className="block">Notes<textarea rows={2} className={input} value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} /></label>
      {note && <p role="alert" className="text-red-600">{note}</p>}
      <div className="flex gap-2"><button className={main} disabled={busy}>Save subscription</button><button type="button" className={button} onClick={onDone}>Cancel</button></div>
    </form>
  );
}

const KIND: Record<string, string> = { started: 'Started', changed: 'Price changed', paused: 'Paused', resumed: 'Resumed', renewed: 'Renewed', canceled: 'Ended' };

function One({ id, onBack, onEdit }: { id: string; onBack: () => void; onEdit: (s: Subscription) => void }) {
  const [s, setS] = useState<(Subscription & { history: Array<{ id: number; day: string; kind: string; mrr: number; previous: number; note: string | null }> }) | null>(null);
  const [leaving, setLeaving] = useState<{ on: string; reason: string } | null>(null);
  const [note, setNote] = useState('');
  const load = useCallback(async () => {
    const r = await request<NonNullable<typeof s>>(`/crm-subscriptions/${id}`);
    if (r.data) setS(r.data);
    else setNote(r.error!);
  }, [id]);
  useEffect(() => { void load(); }, [load]);
  const act = async (body: object) => {
    const r = await request(`/crm-subscriptions/${id}/action`, 'POST', body);
    setNote(r.error ?? '');
    if (!r.error) { setLeaving(null); void load(); }
  };
  const remove = async () => {
    if (!confirm('Delete this subscription? It also disappears from past revenue. To end it, use "End subscription" instead.')) return;
    const r = await request(`/crm-subscriptions/${id}`, 'DELETE');
    if (r.error) setNote(r.error);
    else onBack();
  };
  if (!s) return <p className="text-sm text-gray-500">{note || 'Loading...'}</p>;
  const live = s.status !== 'canceled';
  return (
    <div className="space-y-4 text-sm">
      <button type="button" className={button} onClick={onBack}><ArrowLeft className="h-4 w-4" /> All subscriptions</button>
      {note && <p role="alert" className="text-red-600">{note}</p>}
      <section className="space-y-3 rounded-xl border border-gray-200 bg-white p-5">
        <div className="flex flex-wrap items-center gap-2"><h2 className="text-lg font-semibold text-gray-900">{s.name}</h2><span className={`rounded px-1.5 py-0.5 text-xs ${STATUS[s.status][1]}`}>{STATUS[s.status][0]}</span></div>
        <p>{s.contactId ? <Link className="text-indigo-600 hover:underline" href={`/dashboard/crm/contacts/${s.contactId}`}>{s.customer}</Link> : (s.customer ?? 'Deleted customer')}</p>
        <dl className="grid gap-3 sm:grid-cols-4">
          {[['Price', `${money(s.amount, s.currency)} per ${EVERY[s.interval]}`], ['Started', showDay(s.startOn)], ['Next', next(s)], ['Next invoice', s.recurringInvoiceId ? (s.billingStatus === 'active' && s.nextInvoiceOn ? showDay(s.nextInvoiceOn) : 'None planned') : 'Billing is off']].map(([k, v]) => <div key={k}><dt className="text-gray-500">{k}</dt><dd className="text-gray-900">{v}</dd></div>)}
        </dl>
        {s.cancelReason && <p className="text-gray-700">Reason for ending: {s.cancelReason}</p>}
        {s.notes && <p className="whitespace-pre-wrap text-gray-700">{s.notes}</p>}
        <div className="flex flex-wrap gap-2">
          {live && <button type="button" className={button} onClick={() => onEdit(s)}>Edit</button>}
          {live && s.termMonths && s.status !== 'upcoming' && <button type="button" className={button} onClick={() => { if (confirm(`Renew for another ${s.termMonths} months?`)) void act({ action: 'renew' }); }}>Renew now</button>}
          {s.status === 'active' && <button type="button" className={button} onClick={() => void act({ action: 'pause' })}>Pause</button>}
          {s.status === 'paused' && <button type="button" className={button} onClick={() => void act({ action: 'resume' })}>Resume</button>}
          {live && (s.recurringInvoiceId ? <button type="button" className={button} onClick={() => void act({ action: 'stop_billing' })}>Turn off billing</button> : <button type="button" className={button} onClick={() => void act({ action: 'start_billing' })}>Turn on billing</button>)}
          {live && (s.cancelOn ? <button type="button" className={button} onClick={() => void act({ action: 'keep' })}>Customer stays</button> : <button type="button" className={button} onClick={() => setLeaving({ on: s.renewsOn ?? todayLocal(), reason: '' })}>End subscription</button>)}
          <button type="button" className={`${button} text-red-600`} onClick={() => void remove()}>Delete</button>
        </div>
        {leaving && (
          <form className="flex flex-wrap items-end gap-2 rounded-lg bg-gray-50 p-3" onSubmit={(e) => { e.preventDefault(); void act({ action: 'cancel', on: leaving.on, reason: leaving.reason }); }}>
            <label>Ends on<input type="date" required className={input} value={leaving.on} onChange={(e) => setLeaving({ ...leaving, on: e.target.value })} /></label>
            <label className="min-w-56 flex-1">Why does the customer leave?<input required minLength={2} maxLength={500} className={input} value={leaving.reason} onChange={(e) => setLeaving({ ...leaving, reason: e.target.value })} /></label>
            <button className={main}>End it</button><button type="button" className={button} onClick={() => setLeaving(null)}>Back</button>
          </form>
        )}
      </section>
      <section className="rounded-xl border border-gray-200 bg-white p-5">
        <h3 className="font-medium text-gray-900">History</h3>
        <ul className="mt-2 divide-y divide-gray-100">
          {s.history.map((h) => <li key={h.id} className="flex gap-3 py-2"><span className="w-28 text-gray-500">{showDay(h.day)}</span><span className="flex-1 text-gray-900">{KIND[h.kind]}{h.note ? `: ${h.note}` : ''}</span><span className="tabular-nums text-gray-700">{h.mrr !== h.previous ? `${money(h.previous, s.currency)} to ${money(h.mrr, s.currency)} a month` : ''}</span></li>)}
          {!s.history.length && <li className="py-2 text-gray-500">Nothing yet.</li>}
        </ul>
      </section>
    </div>
  );
}
