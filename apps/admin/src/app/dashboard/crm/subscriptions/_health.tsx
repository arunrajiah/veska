'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { CircleAlert, CircleCheck, Eye, Sparkles } from 'lucide-react';
import { button, request } from '../campaigns/_shared';

type Level = 'good' | 'watch' | 'risk';
interface Customer { key: string; contactId: string | null; name: string; email: string | null; score: number; level: Level; factors: Array<{ text: string; points: number }> }
interface Plan { assessment: string; steps: string[]; email: { subject: string; body: string } | null }

const LEVEL: Record<Level, [string, string, typeof Eye]> = { risk: ['At risk', 'bg-red-50 text-red-700', CircleAlert], watch: ['Watch', 'bg-amber-50 text-amber-700', Eye], good: ['Good', 'bg-green-50 text-green-700', CircleCheck] };

export function Health() {
  const [d, setD] = useState<{ customers: Customer[]; total: number; good: number; watch: number; risk: number } | null>(null);
  const [plans, setPlans] = useState<Record<string, Plan>>({});
  const [busy, setBusy] = useState('');
  const [note, setNote] = useState('');
  useEffect(() => { void request<NonNullable<typeof d>>('/crm-subscriptions/customers').then((r) => { if (r.data) setD(r.data); else setNote(r.error!); }); }, []);
  const plan = async (key: string) => {
    setBusy(key);
    const r = await request<Plan>(`/crm-subscriptions/customers/${encodeURIComponent(key)}/plan`, 'POST', {});
    setBusy('');
    setNote(r.error ?? '');
    if (r.data) setPlans((p) => ({ ...p, [key]: r.data! }));
  };
  if (!d) return <p className="text-sm text-gray-500">{note || 'Loading...'}</p>;
  return (
    <div className="space-y-4 text-sm">
      <p className="text-gray-500">Every paying customer starts at 70 points. Support tickets, late invoices, survey answers and contact move the score. You get a task and a notification when a customer slips below 40.</p>
      {note && <p role="alert" className="text-red-600">{note}</p>}
      {!d.customers.length ? <p className="rounded-xl border border-gray-200 bg-white px-5 py-10 text-center text-gray-500">No paying customers yet. Add a subscription first.</p> : (
        <>
          <p className="text-gray-700">{d.risk} at risk, {d.watch} to watch, {d.good} good</p>
          <ul className="divide-y divide-gray-100 rounded-xl border border-gray-200 bg-white">
            {d.customers.map((c) => {
              const [label, tone, Icon] = LEVEL[c.level];
              const p = plans[c.key];
              return (
                <li key={c.key} className="px-4 py-3">
                  <div className="flex flex-wrap items-center gap-3">
                    <span className="w-8 text-right text-lg font-semibold tabular-nums text-gray-900">{c.score}</span>
                    <span className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-xs ${tone}`}><Icon className="h-3 w-3" /> {label}</span>
                    <span className="min-w-0 flex-1"><span className="block font-medium text-gray-900">{c.contactId ? <Link className="hover:underline" href={`/dashboard/crm/contacts/${c.contactId}`}>{c.name}</Link> : c.name}</span>
                      <span className="block text-gray-500">{c.factors.length ? c.factors.map((f) => `${f.text} (${f.points > 0 ? '+' : ''}${f.points})`).join(', ') : 'Nothing unusual'}</span></span>
                    {c.level !== 'good' && <button type="button" className={button} disabled={busy !== ''} onClick={() => void plan(c.key)}><Sparkles className="h-4 w-4" /> {busy === c.key ? 'Thinking...' : 'What to do'}</button>}
                  </div>
                  {p && (
                    <div className="mt-3 space-y-2 rounded-lg bg-gray-50 p-4 text-gray-700">
                      <p>{p.assessment}</p><ol className="list-decimal pl-5">{p.steps.map((s) => <li key={s}>{s}</li>)}</ol>
                      {p.email && <div className="rounded border border-gray-200 bg-white p-3"><p className="font-medium text-gray-900">{p.email.subject}</p><p className="whitespace-pre-wrap">{p.email.body}</p><button type="button" className={`${button} mt-2`} onClick={() => void navigator.clipboard.writeText(`${p.email!.subject}\n\n${p.email!.body}`).catch(() => setNote('Copying did not work. Select the text instead.'))}>Copy email</button></div>}
                      <p className="text-xs text-gray-500">Written by AI. Check it before you use it.</p>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
          {d.total > d.customers.length && <p className="text-xs text-gray-500">Showing the {d.customers.length} lowest of {d.total}.</p>}
        </>
      )}
    </div>
  );
}
