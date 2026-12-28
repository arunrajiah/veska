'use client';

import { useCallback, useEffect, useState } from 'react';
import { Plus, Sparkles, Trash2, X } from 'lucide-react';
import { button, input, main, request } from './_shared';

export interface Counts { total: number; noEmail: number; optedOut: number; sendable: number }
interface Rule { field: string; op: string; value?: string | number }
export interface Segment { id: string; name: string; match: 'all' | 'any'; rules: Rule[]; counts: Counts | null }
type Draft = Omit<Segment, 'id' | 'counts'> & { id?: string };

const TEXT: Array<[string, string]> = [['is', 'is'], ['is_not', 'is not'], ['contains', 'contains'], ['not_empty', 'is filled in'], ['empty', 'is empty']];
const LIST: Array<[string, string]> = [['is', 'is'], ['is_not', 'is not']];
const NUMBER: Array<[string, string]> = [['at_least', 'is at least'], ['at_most', 'is at most']];
const DAYS: Array<[string, string]> = [['within', 'in the last'], ['not_within', 'not in the last']];
const YES: Array<[string, string]> = [['yes', 'yes'], ['no', 'no']];
const FIELDS: Array<[string, string, Array<[string, string]>]> = [
  ['lifecycleStage', 'Stage', TEXT], ['leadStatus', 'Lead status', TEXT], ['tag', 'Tag', LIST], ['source', 'Source', TEXT], ['score', 'Lead score', NUMBER], ['grade', 'Lead grade', TEXT],
  ['country', 'Country', TEXT], ['region', 'Region', TEXT], ['company', 'Company', TEXT], ['industry', 'Industry', TEXT], ['title', 'Job title', TEXT], ['name', 'Name', TEXT], ['emailDomain', 'Email domain', TEXT],
  ['created', 'Added', DAYS], ['lastActivity', 'Any activity', DAYS], ['lastCampaignOpen', 'Opened a campaign', DAYS], ['openDeal', 'Has an open deal', YES], ['wonDeal', 'Has a won deal', YES], ['subscriber', 'Has a subscription', YES], ['formerSubscriber', 'Ended a subscription', YES], ['health', 'Customer health', NUMBER], ['nps', 'Recommendation score', NUMBER],
];
const field = (key: string) => FIELDS.find((f) => f[0] === key) ?? FIELDS[0]!;
const needsValue = (op: string) => !['empty', 'not_empty', 'yes', 'no'].includes(op);
const describe = (r: Rule) => {
  const [, label, ops] = field(r.field);
  return `${label} ${ops.find((o) => o[0] === r.op)?.[1] ?? r.op}${needsValue(r.op) ? ` ${r.value ?? ''}${ops === DAYS ? ' days' : ''}` : ''}`;
};

export const countText = (c: Counts) =>
  [`${c.sendable} will get an email`, c.optedOut ? `${c.optedOut} opted out or not reachable` : '', c.noEmail ? `${c.noEmail} without a valid email address` : ''].filter(Boolean).join(', ');

export function Segments() {
  const [list, setList] = useState<Segment[] | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [note, setNote] = useState('');
  const load = useCallback(async () => {
    const r = await request<{ segments: Segment[] }>('/crm-campaigns/segments');
    setList(r.data?.segments ?? []);
    if (r.error) setNote(r.error);
  }, []);
  useEffect(() => { void load(); }, [load]);

  if (draft) return <Editor start={draft} onDone={() => { setDraft(null); void load(); }} />;
  if (!list) return <p className="text-sm text-gray-500">Loading...</p>;
  const remove = async (s: Segment) => {
    if (!confirm(`Delete the segment "${s.name}"? The contacts stay.`)) return;
    const r = await request(`/crm-campaigns/segments/${s.id}`, 'DELETE');
    setNote(r.error ?? '');
    void load();
  };
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <p className="flex-1 text-sm text-gray-500">A segment is a group of contacts that match your rules. It is always up to date.</p>
        <button type="button" className={main} onClick={() => setDraft({ name: '', match: 'all', rules: [{ field: 'lifecycleStage', op: 'is', value: 'customer' }] })}>New segment</button>
      </div>
      {note && <p role="alert" className="text-sm text-red-600">{note}</p>}
      {!list.length ? <p className="rounded-xl border border-gray-200 bg-white px-5 py-10 text-center text-sm text-gray-500">No segments yet.</p> : (
        <ul className="divide-y divide-gray-100 rounded-xl border border-gray-200 bg-white text-sm">
          {list.map((s) => (
            <li key={s.id} className="flex items-center gap-3 px-4 py-3">
              <button type="button" className="min-w-0 flex-1 text-left" onClick={() => setDraft(s)}>
                <span className="block font-medium text-gray-900">{s.name}</span>
                <span className="block truncate text-gray-500">{s.rules.map(describe).join(s.match === 'any' ? ' or ' : ' and ')}</span>
              </button>
              <span className="text-right text-gray-500">{s.counts ? `${s.counts.total} contact${s.counts.total === 1 ? '' : 's'}` : ''}</span>
              <button type="button" aria-label={`Delete ${s.name}`} className="text-gray-400 hover:text-red-600" onClick={() => void remove(s)}><Trash2 className="h-4 w-4" /></button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function Editor({ start, onDone }: { start: Draft; onDone: () => void }) {
  const [d, setD] = useState<Draft>(start);
  const [words, setWords] = useState('');
  const [found, setFound] = useState<{ counts: Counts; sample: Array<{ id: string; name: string; email: string | null; company: string | null }> } | null>(null);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const key = JSON.stringify([d.match, d.rules]);
  useEffect(() => {
    let live = true;
    const [match, rules] = JSON.parse(key) as [string, Rule[]];
    const ready = rules.length > 0 && rules.every((r) => !needsValue(r.op) || String(r.value ?? '').trim());
    const timer = setTimeout(() => {
      if (!ready) return setFound(null);
      void request<NonNullable<typeof found>>('/crm-campaigns/segments/preview', 'POST', { match, rules }).then((r) => { if (live) { setFound(r.data ?? null); setNote(r.error ?? ''); } });
    }, 400);
    return () => { live = false; clearTimeout(timer); };
  }, [key]);
  const change = (i: number, r: Partial<Rule>) => setD({ ...d, rules: d.rules.map((x, n) => (n === i ? { ...x, ...r } : x)) });
  const ask = async () => {
    setBusy(true);
    const r = await request<{ match: 'all' | 'any'; rules: Rule[] }>('/crm-campaigns/segments/from-text', 'POST', { text: words });
    setBusy(false);
    setNote(r.error ?? '');
    if (r.data) setD({ ...d, name: d.name || words.slice(0, 80), match: r.data.match, rules: r.data.rules });
  };
  const save = async () => {
    setBusy(true);
    const r = await request(`/crm-campaigns/segments${d.id ? `/${d.id}` : ''}`, d.id ? 'PUT' : 'POST', { name: d.name, match: d.match, rules: d.rules });
    setBusy(false);
    if (r.error) setNote(r.error);
    else onDone();
  };
  return (
    <div className="space-y-4 rounded-xl border border-gray-200 bg-white p-5 text-sm">
      <form className="flex flex-wrap items-end gap-2" onSubmit={(e) => { e.preventDefault(); void ask(); }}>
        <label className="min-w-64 flex-1">Describe who you want to reach<input className={input} value={words} onChange={(e) => setWords(e.target.value)} placeholder="Customers in Germany without activity for 60 days" /></label>
        <button className={button} disabled={busy || words.trim().length < 3}><Sparkles className="h-4 w-4" /> Create rules</button>
      </form>
      <label className="block">Name<input className={input} value={d.name} maxLength={100} onChange={(e) => setD({ ...d, name: e.target.value })} /></label>
      <label className="flex items-center gap-2">Contacts that match
        <select className="rounded border border-gray-300 px-2 py-1.5" value={d.match} onChange={(e) => setD({ ...d, match: e.target.value as Draft['match'] })}><option value="all">all rules</option><option value="any">any rule</option></select>
      </label>
      <ul className="space-y-2">
        {d.rules.map((r, i) => {
          const [, , ops] = field(r.field);
          return (
            <li key={i} className="flex flex-wrap items-center gap-2">
              <select aria-label="Field" className="rounded border border-gray-300 px-2 py-1.5" value={r.field} onChange={(e) => { const next = field(e.target.value)[2]; change(i, next === ops ? { field: e.target.value } : { field: e.target.value, op: next[0]![0], value: '' }); }}>
                {FIELDS.map(([k, label]) => <option key={k} value={k}>{label}</option>)}
              </select>
              <select aria-label="Condition" className="rounded border border-gray-300 px-2 py-1.5" value={r.op} onChange={(e) => change(i, { op: e.target.value })}>{ops.map(([k, label]) => <option key={k} value={k}>{label}</option>)}</select>
              {needsValue(r.op) && <input aria-label="Value" type={ops === NUMBER || ops === DAYS ? 'number' : 'text'} min={ops === DAYS ? 1 : 0} placeholder={ops === TEXT || ops === LIST ? 'One or more, with commas' : ''} className="min-w-32 flex-1 rounded border border-gray-300 px-2 py-1.5" value={r.value ?? ''} onChange={(e) => change(i, { value: e.target.value })} />}
              {ops === DAYS && <span>days</span>}
              <button type="button" aria-label="Remove rule" className="text-gray-400 hover:text-red-600" onClick={() => setD({ ...d, rules: d.rules.filter((_, n) => n !== i) })}><X className="h-4 w-4" /></button>
            </li>
          );
        })}
      </ul>
      <button type="button" className={button} onClick={() => setD({ ...d, rules: [...d.rules, { field: 'country', op: 'is', value: '' }] })}><Plus className="h-4 w-4" /> Add rule</button>
      {found && (
        <div className="rounded-lg bg-gray-50 p-4">
          <p className="font-medium text-gray-900">{found.counts.total} contact{found.counts.total === 1 ? '' : 's'}</p>
          <p className="text-gray-500">{countText(found.counts)}</p>
          <ul className="mt-2 text-gray-700">{found.sample.map((p) => <li key={p.id} className="truncate">{[p.name, p.company, p.email].filter(Boolean).join(', ')}</li>)}</ul>
        </div>
      )}
      {note && <p role="alert" className="text-red-600">{note}</p>}
      <div className="flex gap-2"><button type="button" className={main} disabled={busy} onClick={() => void save()}>Save segment</button><button type="button" className={button} onClick={onDone}>Cancel</button></div>
    </div>
  );
}
