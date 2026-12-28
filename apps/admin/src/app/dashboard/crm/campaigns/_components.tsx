'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { ArrowLeft, Copy, Megaphone, Send, Sparkles, Trash2 } from 'lucide-react';
import { Segments, countText, type Counts, type Segment } from './_segments';
import { button, input, main, request } from './_shared';

type Status = 'draft' | 'scheduled' | 'sending' | 'sent' | 'stopped';
interface Stats { recipients: number; sent: number; failed: number; skipped: number; opened: number; clicked: number; unsubscribed: number; bounced: number }
interface Campaign extends Stats { id: string; name: string; subject: string; status: Status; error: string | null; audience: 'all' | 'segment'; segmentName: string | null; scheduledAt: string | null; finishedAt: string | null }
interface Overview { campaigns: Campaign[]; emailReady: boolean; publicAddress: boolean; lastAddress: string }
interface Detail {
  id: string; name: string; subject: string; subjectB: string | null; body: string; address: string; audience: 'all' | 'segment'; segmentId: string | null; surveyId: string | null; status: Status; error: string | null; scheduledAt: string | null; problem: string | null;
  variants: Array<Stats & { variant: 'a' | 'b' }>;
  people: Array<{ contactId: string; name: string; email: string; status: string; variant: string; openedAt: string | null; clickedAt: string | null; unsubscribedAt: string | null; bouncedAt: string | null }>;
}

const STATUS: Record<Status, [string, string]> = {
  draft: ['Draft', 'bg-gray-100 text-gray-700'], scheduled: ['Scheduled', 'bg-blue-50 text-blue-700'], sending: ['Sending', 'bg-amber-50 text-amber-700'], sent: ['Sent', 'bg-green-50 text-green-700'], stopped: ['Stopped', 'bg-red-50 text-red-700'],
};
const percent = (n: number, of: number) => (of ? `${Math.round((n / of) * 100)}%` : '0%');
const when = (d: string) => new Date(d).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const Badge = ({ status }: { status: Status }) => <span className={`rounded px-1.5 py-0.5 text-xs ${STATUS[status][1]}`}>{STATUS[status][0]}</span>;

export function Campaigns() {
  const [tab, setTab] = useState<'campaigns' | 'segments' | 'optouts'>('campaigns');
  return (
    <div className="space-y-5">
      <div>
        <h1 className="flex items-center gap-2 text-xl font-semibold text-gray-900"><Megaphone className="h-5 w-5 text-indigo-600" /> Campaigns</h1>
        <p className="text-sm text-gray-500">Send an email to a group of contacts and see who opens it and clicks.</p>
      </div>
      <div className="flex gap-1 border-b border-gray-200">
        {([['campaigns', 'Campaigns'], ['segments', 'Segments'], ['optouts', 'Opt-outs']] as const).map(([t, label]) => (
          <button key={t} type="button" aria-pressed={t === tab} onClick={() => setTab(t)} className={`-mb-px border-b-2 px-3 py-2 text-sm ${t === tab ? 'border-indigo-600 font-medium text-gray-900' : 'border-transparent text-gray-500 hover:text-gray-900'}`}>{label}</button>
        ))}
      </div>
      {tab === 'campaigns' ? <List /> : tab === 'segments' ? <Segments /> : <OptOuts />}
    </div>
  );
}

function List() {
  const [o, setO] = useState<Overview | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const load = useCallback(async () => {
    const r = await request<Overview>('/crm-campaigns');
    if (r.data) setO(r.data);
    else setNote(r.error!);
  }, []);
  useEffect(() => { void load(); }, [load, open]);
  const create = async () => {
    const r = await request<{ id: string }>('/crm-campaigns', 'POST', { name: 'New campaign', address: o?.lastAddress ?? '' });
    if (r.data) setOpen(r.data.id);
    else setNote(r.error!);
  };
  if (open) return <One id={open} onOpen={setOpen} onBack={() => setOpen(null)} />;
  if (!o) return <p className="text-sm text-gray-500">{note || 'Loading...'}</p>;
  return (
    <div className="space-y-4">
      {!o.emailReady && <p className="rounded-lg bg-amber-50 px-4 py-3 text-sm text-amber-800">Set up outgoing email under <Link className="underline" href="/dashboard/settings">Settings</Link> before you send a campaign.</p>}
      {!o.publicAddress && <p className="rounded-lg bg-amber-50 px-4 py-3 text-sm text-amber-800">The unsubscribe and survey links need a public https address. Set API_PUBLIC_URL on your server, or people outside your network cannot open them.</p>}
      <div className="flex justify-end"><button type="button" className={main} onClick={() => void create()}>New campaign</button></div>
      {note && <p role="alert" className="text-sm text-red-600">{note}</p>}
      {!o.campaigns.length ? <p className="rounded-xl border border-gray-200 bg-white px-5 py-10 text-center text-sm text-gray-500">No campaigns yet.</p> : (
        <div className="overflow-x-auto rounded-xl border border-gray-200 bg-white">
          <table className="w-full text-left text-sm">
            <thead className="text-xs text-gray-500"><tr><th className="px-4 py-2 font-medium">Campaign</th><th className="px-4 py-2 font-medium">Status</th><th className="px-4 py-2 text-right font-medium">Sent</th><th className="px-4 py-2 text-right font-medium">Opened</th><th className="px-4 py-2 text-right font-medium">Clicked</th><th className="px-4 py-2 text-right font-medium">Unsubscribed</th></tr></thead>
            <tbody className="divide-y divide-gray-100">
              {o.campaigns.map((c) => (
                <tr key={c.id}>
                  <td className="max-w-xs px-4 py-3"><button type="button" className="block w-full text-left" onClick={() => setOpen(c.id)}><span className="block truncate font-medium text-gray-900">{c.name}</span><span className="block truncate text-gray-500">{c.audience === 'all' ? 'All contacts' : (c.segmentName ?? 'No segment')}{c.status === 'scheduled' && c.scheduledAt ? `, ${when(c.scheduledAt)}` : ''}</span></button></td>
                  <td className="px-4 py-3"><Badge status={c.status} /></td>
                  <td className="px-4 py-3 text-right text-gray-700">{c.recipients ? `${c.sent} of ${c.recipients}` : ''}</td>
                  <td className="px-4 py-3 text-right text-gray-700">{c.sent ? percent(c.opened, c.sent) : ''}</td><td className="px-4 py-3 text-right text-gray-700">{c.sent ? percent(c.clicked, c.sent) : ''}</td><td className="px-4 py-3 text-right text-gray-700">{c.sent ? c.unsubscribed : ''}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="text-xs text-gray-500">Opens are an estimate. Some mail programs load every email automatically, others block it. Clicks are more reliable, but security scanners can click too.</p>
    </div>
  );
}

function One({ id, onBack, onOpen }: { id: string; onBack: () => void; onOpen: (id: string) => void }) {
  const [d, setD] = useState<Detail | null>(null);
  const [note, setNote] = useState('');
  const load = useCallback(async () => {
    const r = await request<Detail>(`/crm-campaigns/${id}`);
    if (r.data) setD(r.data);
    else setNote(r.error!);
  }, [id]);
  useEffect(() => { setD(null); void load(); }, [load]);
  const running = d?.status === 'sending';
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => { if (!document.hidden) void load(); }, 5000);
    return () => clearInterval(timer);
  }, [running, load]);
  const act = async (path: string, method = 'POST') => {
    const r = await request<{ id?: string }>(`/crm-campaigns/${id}${path}`, method, method === 'POST' ? {} : undefined);
    if (r.error) return setNote(r.error);
    if (path === '/copy' && r.data?.id) return onOpen(r.data.id);
    if (method === 'DELETE') return onBack();
    return load();
  };
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className={button} onClick={onBack}><ArrowLeft className="h-4 w-4" /> All campaigns</button>
        <span className="flex-1" />
        {d && <Badge status={d.status} />}
        {d && ['scheduled', 'sending'].includes(d.status) && <button type="button" className={button} onClick={() => { if (d.status === 'scheduled' || confirm('Stop sending? Everyone who has not got the email yet will be left out.')) void act('/stop'); }}>{d.status === 'scheduled' ? 'Cancel and edit' : 'Stop'}</button>}
        {d && <button type="button" className={button} onClick={() => void act('/copy')}><Copy className="h-4 w-4" /> Copy</button>}
        {d && d.status !== 'sending' && <button type="button" aria-label="Delete campaign" className={button} onClick={() => { if (confirm(`Delete "${d.name}" and its results?`)) void act('', 'DELETE'); }}><Trash2 className="h-4 w-4" /></button>}
      </div>
      {note && <p role="alert" className="text-sm text-red-600">{note}</p>}
      {!d ? <p className="text-sm text-gray-500">Loading...</p> : d.status === 'draft' ? <Editor key={d.id} d={d} onSent={() => void load()} /> : <Results d={d} />}
    </div>
  );
}

function Editor({ d, onSent }: { d: Detail; onSent: () => void }) {
  const [f, setF] = useState({ name: d.name, subject: d.subject, subjectB: d.subjectB ?? '', body: d.body, address: d.address, audience: d.audience, segmentId: d.segmentId ?? '', surveyId: d.surveyId ?? '' });
  const [segments, setSegments] = useState<Segment[]>([]);
  const [surveys, setSurveys] = useState<Array<{ id: string; name: string }>>([]);
  const [goal, setGoal] = useState('');
  const [at, setAt] = useState('');
  const [preview, setPreview] = useState<{ counts: Counts | null; mail: { subject: string; html: string } } | null>(null);
  const [note, setNote] = useState<{ text: string; ok?: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    void request<{ segments: Segment[] }>('/crm-campaigns/segments').then((r) => setSegments(r.data?.segments ?? []));
    void request<{ surveys: Array<{ id: string; name: string }> }>('/crm-surveys').then((r) => setSurveys(r.data?.surveys ?? []));
  }, []);
  const save = useCallback(async () => (await request(`/crm-campaigns/${d.id}`, 'PUT', { ...f, segmentId: f.segmentId || null, surveyId: f.surveyId || null })).error, [d.id, f]);
  // Saves while typing and shows how the email looks for a real contact.
  useEffect(() => {
    let live = true;
    const timer = setTimeout(async () => {
      if (!f.name.trim()) return;
      const error = await save();
      if (!live) return;
      if (error) return setNote({ text: error });
      const r = await request<NonNullable<typeof preview>>(`/crm-campaigns/${d.id}/preview`);
      if (live && r.data) setPreview(r.data);
    }, 700);
    return () => { live = false; clearTimeout(timer); };
  }, [save, d.id, f.name]);
  const run = async (fn: () => Promise<{ text: string; ok?: boolean } | null>) => { setBusy(true); setNote(null); setNote(await fn()); setBusy(false); };
  const write = () => run(async () => {
    const audience = f.audience === 'all' ? 'all contacts' : segments.find((s) => s.id === f.segmentId)?.name;
    const r = await request<{ subject: string; subjectB: string; body: string }>('/crm-campaigns/draft', 'POST', { goal, ...(audience ? { audience } : {}) });
    if (!r.data) return { text: r.error! };
    setF({ ...f, subject: r.data.subject, body: r.data.body });
    return { text: 'Draft written. Check every fact before you send it.', ok: true };
  });
  const test = () => run(async () => {
    const error = await save();
    if (error) return { text: error };
    const r = await request<{ sentTo: string }>(`/crm-campaigns/${d.id}/test`, 'POST', {});
    return r.data ? { text: `Test sent to ${r.data.sentTo}.`, ok: true } : { text: r.error! };
  });
  const send = () => run(async () => {
    const error = await save();
    if (error) return { text: error };
    // The text and the audience are read again, so the number in the question is the current one.
    const now = await request<NonNullable<typeof preview>>(`/crm-campaigns/${d.id}/preview`);
    const n = now.data?.counts?.sendable ?? 0;
    if (!confirm(at ? `Schedule this email for ${when(new Date(at).toISOString())}? Today it would go to ${n} people.` : `Send this email to ${n} ${n === 1 ? 'person' : 'people'} now?`)) return null;
    const r = await request(`/crm-campaigns/${d.id}/send`, 'POST', at ? { at: new Date(at).toISOString() } : {});
    if (r.error) return { text: r.error };
    onSent();
    return null;
  });
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <div className="space-y-4 rounded-xl border border-gray-200 bg-white p-5 text-sm">
        <label className="block">Name (only you see it)<input className={input} value={f.name} maxLength={120} onChange={set('name')} /></label>
        <label className="block">Who gets it
          <select className={input} value={f.audience === 'all' ? 'all' : f.segmentId} onChange={(e) => setF({ ...f, audience: e.target.value === 'all' ? 'all' : 'segment', segmentId: e.target.value === 'all' ? '' : e.target.value })}>
            <option value="">Choose a segment</option>{segments.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}<option value="all">All contacts</option>
          </select>
        </label>
        {preview?.counts && <p className="text-gray-500">{countText(preview.counts)}. An address that is used twice gets one email.</p>}
        <div className="rounded-lg bg-gray-50 p-3">
          <label className="block">Let AI write a first draft<textarea className={input} rows={2} value={goal} onChange={(e) => setGoal(e.target.value)} placeholder="What is it about, and what should people do?" /></label>
          <button type="button" className={`${button} mt-2`} disabled={busy || goal.trim().length < 5} onClick={() => { if (!f.body.trim() || confirm('Replace the current text?')) void write(); }}><Sparkles className="h-4 w-4" /> Write draft</button>
        </div>
        <label className="block">Subject<input className={input} value={f.subject} maxLength={200} onChange={set('subject')} /></label>
        <label className="block">Second subject to compare (optional)<input className={input} value={f.subjectB} maxLength={200} onChange={set('subjectB')} placeholder="Half of the people get this one" /></label>
        <label className="block">Text<textarea className={`${input} font-mono`} rows={12} value={f.body} onChange={set('body')} /></label>
        <p className="text-xs text-gray-500"># heading, - list, **bold**, [Button](https://...) on its own line. Placeholders: {'{{first_name | there}}, {{name}}, {{company | your company}}'}.</p>
        <label className="block">Survey at the end (optional)<select className={input} value={f.surveyId} onChange={set('surveyId')}><option value="">None</option>{surveys.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></label>
        <label className="block">Your postal address (shown at the bottom)<input className={input} value={f.address} maxLength={300} onChange={set('address')} /></label>
        <label className="block">Send later (optional)<input type="datetime-local" className={input} value={at} onChange={(e) => setAt(e.target.value)} /></label>
        <p className="text-xs text-gray-500">Send only to people who agreed to get marketing emails or are otherwise allowed to get them where they live.</p>
        {note && <p role="alert" className={note.ok ? 'text-green-700' : 'text-red-600'}>{note.text}</p>}
        <div className="flex flex-wrap gap-2">
          <button type="button" className={`${main} inline-flex items-center gap-1`} disabled={busy} onClick={() => void send()}><Send className="h-4 w-4" /> {at ? 'Schedule' : 'Send now'}</button>
          <button type="button" className={button} disabled={busy} onClick={() => void test()}>Send me a test</button>
        </div>
      </div>
      <div className="flex min-h-96 flex-col rounded-xl border border-gray-200 bg-white text-sm">
        <p className="truncate border-b border-gray-200 px-4 py-3"><span className="text-gray-500">Subject: </span><span className="font-medium text-gray-900">{preview?.mail.subject}</span></p>
        <iframe title="Preview" sandbox="" srcDoc={preview?.mail.html ?? ''} className="w-full flex-1 rounded-b-xl bg-white" />
      </div>
    </div>
  );
}

function Results({ d }: { d: Detail }) {
  const sum = (k: keyof Stats) => d.variants.reduce((n, v) => n + v[k], 0);
  const sent = sum('sent');
  const tiles: Array<[string, ReactNode, string]> = [
    ['Sent', `${sent} of ${sum('recipients')}`, [sum('failed') ? `${sum('failed')} failed` : '', sum('bounced') ? `${sum('bounced')} undeliverable` : '', sum('skipped') ? `${sum('skipped')} left out` : ''].filter(Boolean).join(', ')],
    ['Opened', percent(sum('opened'), sent), `${sum('opened')} people`], ['Clicked', percent(sum('clicked'), sent), `${sum('clicked')} people`], ['Unsubscribed', percent(sum('unsubscribed'), sent), `${sum('unsubscribed')} people`],
  ];
  return (
    <div className="space-y-4 text-sm">
      <div><h2 className="text-lg font-semibold text-gray-900">{d.name}</h2><p className="text-gray-500">{d.subject}</p></div>
      {d.error && <p className="rounded-lg bg-red-50 px-4 py-3 text-red-700">{d.error}</p>}
      {d.status === 'scheduled' ? <p className="text-gray-700">Goes out on {when(d.scheduledAt!)}. Who gets it is decided at that moment.</p> : (
        <>
          <div className="grid gap-3 sm:grid-cols-4">{tiles.map(([label, value, sub]) => <div key={label} className="rounded-xl border border-gray-200 bg-white p-4"><p className="text-gray-500">{label}</p><p className="text-xl font-semibold text-gray-900">{value}</p><p className="text-xs text-gray-500">{sub}</p></div>)}</div>
          {d.subjectB && (
            <div className="overflow-x-auto rounded-xl border border-gray-200 bg-white">
              <table className="w-full text-left"><thead className="text-xs text-gray-500"><tr><th className="px-4 py-2 font-medium">Subject</th><th className="px-4 py-2 text-right font-medium">Sent</th><th className="px-4 py-2 text-right font-medium">Opened</th><th className="px-4 py-2 text-right font-medium">Clicked</th></tr></thead>
                <tbody className="divide-y divide-gray-100">{d.variants.map((v) => <tr key={v.variant}><td className="px-4 py-2 text-gray-900">{v.variant === 'a' ? d.subject : d.subjectB}</td><td className="px-4 py-2 text-right">{v.sent}</td><td className="px-4 py-2 text-right">{percent(v.opened, v.sent)}</td><td className="px-4 py-2 text-right">{percent(v.clicked, v.sent)}</td></tr>)}</tbody></table>
              {sent < 200 && <p className="px-4 py-2 text-xs text-gray-500">With this few emails, a difference can be chance.</p>}
            </div>
          )}
          <ul className="divide-y divide-gray-100 rounded-xl border border-gray-200 bg-white">
            {d.people.map((p) => (
              <li key={p.email} className="flex items-center gap-3 px-4 py-2">
                <Link href={`/dashboard/crm/contacts/${p.contactId}`} className="min-w-0 flex-1 truncate text-gray-900 hover:underline">{p.name}</Link><span className="hidden min-w-0 flex-1 truncate text-gray-500 sm:block">{p.email}</span>
                <span className="text-gray-500">{p.bouncedAt ? 'Address does not work' : p.unsubscribedAt ? 'Unsubscribed' : p.clickedAt ? 'Clicked' : p.openedAt ? 'Opened' : ({ pending: 'Waiting', sending: 'Waiting', sent: 'Sent', failed: 'Failed', skipped: 'Left out' }[p.status] ?? p.status)}</span>
              </li>
            ))}
          </ul>
          {sum('recipients') > d.people.length && <p className="text-xs text-gray-500">Showing the first {d.people.length}.</p>}
        </>
      )}
    </div>
  );
}

function OptOuts() {
  const [q, setQ] = useState('');
  const [email, setEmail] = useState('');
  const [r, setR] = useState<{ optOuts: Array<{ email: string; source: string; detail: string | null; createdAt: string }>; total: number } | null>(null);
  const [note, setNote] = useState('');
  const load = useCallback(async () => {
    const x = await request<NonNullable<typeof r>>(`/crm-campaigns/opt-outs?q=${encodeURIComponent(q)}`);
    if (x.data) setR(x.data);
    else setNote(x.error!);
  }, [q]);
  useEffect(() => { const t = setTimeout(() => void load(), 300); return () => clearTimeout(t); }, [load]);
  const act = async (path: string, address: string) => {
    const x = await request(`/crm-campaigns/opt-outs${path}`, 'POST', { email: address });
    setNote(x.error ?? '');
    if (!x.error) { setEmail(''); void load(); }
  };
  return (
    <div className="space-y-4 text-sm">
      <p className="text-gray-500">These addresses never get campaigns, sequences or surveys, even if the contact is deleted or imported again. Contacts marked &quot;do not contact&quot; are left out as well.</p>
      <form className="flex flex-wrap items-end gap-2" onSubmit={(e) => { e.preventDefault(); void act('', email); }}>
        <label className="min-w-56 flex-1">Add an address<input type="email" required className={input} value={email} onChange={(e) => setEmail(e.target.value)} /></label><button className={button}>Add</button>
        <label className="min-w-56 flex-1">Search<input className={input} value={q} onChange={(e) => setQ(e.target.value)} /></label>
      </form>
      {note && <p role="alert" className="text-red-600">{note}</p>}
      {r && (r.optOuts.length ? (
        <ul className="divide-y divide-gray-100 rounded-xl border border-gray-200 bg-white">
          {r.optOuts.map((o) => (
            <li key={o.email} className="flex items-center gap-3 px-4 py-2"><span className="min-w-0 flex-1 truncate text-gray-900">{o.email}</span><span className="text-gray-500" title={o.detail ?? undefined}>{o.source === 'link' ? 'Unsubscribed' : o.source === 'bounce' ? 'Address does not work' : 'Added by hand'}, {when(o.createdAt)}</span>
              <button type="button" className="text-gray-500 hover:text-red-600" onClick={() => { if (confirm(`Remove ${o.email}? ${o.source === 'bounce' ? 'Only do this if the address works again.' : 'Only do this if the person asked to get emails again.'}`)) void act('/remove', o.email); }}>Remove</button></li>
          ))}
        </ul>
      ) : <p className="rounded-xl border border-gray-200 bg-white px-5 py-10 text-center text-gray-500">{q ? 'Nothing found.' : 'Nobody has opted out.'}</p>)}
      {r && r.total > r.optOuts.length && <p className="text-xs text-gray-500">Showing {r.optOuts.length} of {r.total}. Search to find others.</p>}
    </div>
  );
}
