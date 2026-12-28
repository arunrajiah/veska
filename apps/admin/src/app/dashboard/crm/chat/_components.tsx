'use client';

import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Copy, MessagesSquare, Plus, Sparkles, Trash2 } from 'lucide-react';
import { apiRequest } from '@/lib/api-client';

interface Session { id: string; status: Status; name: string | null; email: string | null; phone: string | null; contactName: string | null; lastMessage: string | null; updatedAt: string; online: boolean }
type Status = 'ai' | 'waiting' | 'human' | 'closed';
interface Detail extends Omit<Session, 'lastMessage' | 'updatedAt' | 'contactName'> { page: string | null; contactId: string | null; messages: Array<{ id: number; from: 'visitor' | 'ai' | 'team'; text: string; createdAt: string }> }
interface Widget {
  id?: string; name: string; title: string; greeting: string; color: string; active: boolean; ai: boolean; about: string; categoryIds: string[]; bookingPageId: string | null;
  dailyLimit: number; domains: string[]; embed?: string; url?: string;
}
interface Setup { widgets: Widget[]; categories: Array<{ id: string; name: string; articles: number }>; bookingPages: Array<{ id: string; name: string }> }

const STATUS: Record<Status, [string, string]> = {
  waiting: ['Waiting', 'bg-red-50 text-red-700'], human: ['With the team', 'bg-blue-50 text-blue-700'], ai: ['AI', 'bg-gray-100 text-gray-700'], closed: ['Closed', 'bg-gray-100 text-gray-500'],
};
const input = 'mt-1 block w-full rounded border border-gray-300 px-2 py-1.5';
const button = 'inline-flex items-center gap-1 rounded-md border border-gray-300 px-3 py-1.5 text-sm text-gray-700 hover:bg-gray-50 disabled:opacity-50';
const main = 'rounded-md bg-indigo-600 px-3 py-2 text-sm font-medium text-white disabled:opacity-50';

async function request<T>(path: string, method = 'GET', body?: object): Promise<{ data?: T; error?: string }> {
  const r = await apiRequest(path, { method, cache: 'no-store', ...(body ? { body: JSON.stringify(body) } : {}) }).catch(() => null);
  const d = ((await r?.json().catch(() => ({}))) ?? {}) as T & { error?: unknown };
  return r?.ok ? { data: d } : { error: typeof d.error === 'string' ? d.error : 'That did not work. Try again.' };
}

export function WebsiteChat() {
  const [tab, setTab] = useState<'chats' | 'setup'>('chats');
  const [waiting, setWaiting] = useState(0);
  return (
    <div className="space-y-5">
      <div>
        <h1 className="flex items-center gap-2 text-xl font-semibold text-gray-900"><MessagesSquare className="h-5 w-5 text-indigo-600" /> Website chat</h1>
        <p className="text-sm text-gray-500">An AI assistant answers visitors on your website, collects leads, and hands over to your team when a person is needed.</p>
      </div>
      <div className="flex gap-1 border-b border-gray-200">
        {(['chats', 'setup'] as const).map((t) => (
          <button key={t} type="button" aria-pressed={t === tab} onClick={() => setTab(t)} className={`-mb-px border-b-2 px-3 py-2 text-sm ${t === tab ? 'border-indigo-600 font-medium text-gray-900' : 'border-transparent text-gray-500 hover:text-gray-900'}`}>
            {t === 'chats' ? `Conversations${waiting ? ` (${waiting} waiting)` : ''}` : 'Setup'}
          </button>
        ))}
      </div>
      {tab === 'chats' ? <Chats onWaiting={setWaiting} /> : <SetupTab />}
    </div>
  );
}

function Chats({ onWaiting }: { onWaiting: (n: number) => void }) {
  const [sessions, setSessions] = useState<Session[] | null>(null);
  const [chosen, setChosen] = useState<string | null>(null);
  const [detail, setDetail] = useState<Detail | null>(null);
  const [text, setText] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const end = useRef<HTMLDivElement>(null);

  const load = useCallback(async () => {
    const [s, d] = await Promise.all([request<{ sessions: Session[]; waiting: number }>('/crm-chat/sessions'), chosen ? request<Detail>(`/crm-chat/sessions/${chosen}`) : null]);
    if (s.data) { setSessions(s.data.sessions); onWaiting(s.data.waiting); } else { setSessions((old) => old ?? []); setNote(s.error!); }
    if (d?.data) setDetail(d.data);
  }, [chosen, onWaiting]);
  useEffect(() => {
    void load();
    const timer = setInterval(() => { if (!document.hidden) void load(); }, 5000);
    return () => clearInterval(timer);
  }, [load]);
  const count = detail?.messages.length;
  useEffect(() => { end.current?.scrollIntoView({ block: 'nearest' }); }, [count, chosen]);

  const act = async (path: string, method: string, body?: object) => {
    setBusy(true);
    setNote('');
    const r = await request<{ emailed?: boolean; text?: string }>(`/crm-chat/sessions/${chosen}${path}`, method, body);
    setBusy(false);
    if (r.error) setNote(r.error);
    else await load();
    return r.data;
  };
  const send = async () => {
    const r = await act('/messages', 'POST', { text });
    if (!r) return;
    setText('');
    if (r.emailed) setNote('The visitor has left, so your reply was also sent by email.');
    else if (detail && !detail.online && !detail.email) setNote('The visitor has left without an email address. They see your reply when they come back.');
  };

  if (!sessions) return <p className="text-sm text-gray-500">Loading...</p>;
  if (!sessions.length) return <p className="rounded-xl border border-gray-200 bg-white px-5 py-10 text-center text-sm text-gray-500">{note || 'No conversations yet. Add the chat to your website under Setup.'}</p>;
  return (
    <div className="grid gap-4 md:grid-cols-[18rem_1fr]">
      <ul className="max-h-[70vh] divide-y divide-gray-100 overflow-y-auto rounded-xl border border-gray-200 bg-white">
        {sessions.map((s) => (
          <li key={s.id}>
            <button type="button" aria-pressed={s.id === chosen} onClick={() => { setChosen(s.id); setDetail(null); setText(''); setNote(''); }} className={`w-full px-4 py-3 text-left text-sm ${s.id === chosen ? 'bg-gray-100' : 'hover:bg-gray-50'}`}>
              <span className="flex items-center gap-2">
                <span className="min-w-0 flex-1 truncate font-medium text-gray-900">{s.contactName ?? s.name ?? s.email ?? 'Visitor'}</span>
                {s.online && <span className="h-2 w-2 rounded-full bg-green-500" title="Online" />}
                <span className={`rounded px-1.5 py-0.5 text-xs ${STATUS[s.status][1]}`}>{STATUS[s.status][0]}</span>
              </span>
              <span className="block truncate text-gray-500">{s.lastMessage}</span>
            </button>
          </li>
        ))}
      </ul>
      <section className="flex max-h-[70vh] min-h-[24rem] flex-col rounded-xl border border-gray-200 bg-white text-sm">
        {!detail ? <p className="m-auto text-gray-500">{chosen ? 'Loading...' : 'Choose a conversation'}</p> : (
          <>
            <header className="flex flex-wrap items-center gap-3 border-b border-gray-100 px-4 py-3 text-gray-600">
              <span className="min-w-[14rem] max-w-full flex-1 break-words">
                <span className="font-medium text-gray-900">{detail.name ?? 'Visitor'}</span> {[detail.email, detail.phone].filter(Boolean).join(', ')}
                {detail.page && <span className="block break-all text-xs text-gray-500">On {detail.page}</span>}
              </span>
              {detail.contactId && <Link href={`/dashboard/crm/contacts/${detail.contactId}`} className="text-indigo-600 hover:underline">Open contact</Link>}
              {detail.status !== 'ai' && <button type="button" disabled={busy} className={button} onClick={() => void act('/status', 'POST', { status: 'ai' })}>Let the AI answer</button>}
              {detail.status !== 'closed' && <button type="button" disabled={busy} className={button} onClick={() => void act('/status', 'POST', { status: 'closed' })}>Close</button>}
              <button type="button" aria-label="Delete conversation" disabled={busy} className="rounded p-1.5 text-red-600 hover:bg-red-50" onClick={() => { if (window.confirm('Delete this conversation? This cannot be undone.')) void act('', 'DELETE').then((r) => { if (r) { setChosen(null); setDetail(null); } }); }}><Trash2 className="h-4 w-4" /></button>
            </header>
            <div className="flex-1 space-y-2 overflow-y-auto p-4">
              {detail.messages.map((m) => (
                <div key={m.id} className={`max-w-[80%] whitespace-pre-wrap break-words rounded-xl px-3 py-2 ${m.from === 'visitor' ? 'bg-gray-100 text-gray-900' : m.from === 'ai' ? 'ml-auto bg-indigo-50 text-gray-900' : 'ml-auto bg-indigo-600 text-white'}`}>
                  {m.from === 'ai' && <span className="block text-xs text-gray-500">AI</span>}{m.text}
                </div>
              ))}
              <div ref={end} />
            </div>
            {note && <p role="status" className="px-4 pb-2 text-gray-600">{note}</p>}
            <form className="flex items-end gap-2 border-t border-gray-100 p-3" onSubmit={(e) => { e.preventDefault(); void send(); }}>
              <textarea aria-label="Your reply" required rows={2} maxLength={4000} value={text} onChange={(e) => setText(e.target.value)} placeholder={detail.status === 'ai' ? 'Reply to take over from the AI' : 'Write a reply'} className="flex-1 rounded border border-gray-300 px-2 py-1.5" />
              <button type="button" disabled={busy} className={button} title="Let the AI write a draft" onClick={() => void act('/suggest', 'POST').then((r) => { if (r?.text) setText(r.text); })}><Sparkles className="h-4 w-4" /> Draft</button>
              <button disabled={busy || !text.trim()} className={main}>Send</button>
            </form>
          </>
        )}
      </section>
    </div>
  );
}

const NEW: Widget = {
  name: 'Website', title: 'Chat with us', greeting: 'Hello! How can I help you?', color: '#4f46e5', active: true, ai: true, about: '', categoryIds: [], bookingPageId: null, dailyLimit: 300, domains: [],
};

function SetupTab() {
  const [setup, setSetup] = useState<Setup | null>(null);
  const [editing, setEditing] = useState<Widget | null>(null);
  const [note, setNote] = useState('');
  const load = useCallback(async () => {
    const r = await request<Setup>('/crm-chat/widgets');
    if (r.data) setSetup(r.data); else setNote(r.error!);
  }, []);
  useEffect(() => { void load(); }, [load]);
  if (!setup) return <p className="text-sm text-gray-500">{note || 'Loading...'}</p>;
  return (
    <div className="max-w-3xl space-y-4">
      {note && <p role="status" className="rounded-md border border-gray-200 bg-gray-50 px-3 py-2 text-sm text-gray-700">{note}</p>}
      {setup.widgets.map((w) => editing?.id === w.id ? null : (
        <section key={w.id} className="space-y-3 rounded-xl border border-gray-200 bg-white p-5 text-sm text-gray-600">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="flex-1 font-semibold text-gray-900">{w.name}{!w.active && <span className="ml-2 font-normal text-gray-500">(off)</span>}</h2>
            <a className={button} href={w.url} target="_blank" rel="noreferrer">Try it</a>
            <button type="button" className={button} onClick={() => setEditing(w)}>Edit</button>
            <button type="button" aria-label={`Delete ${w.name}`} className="rounded p-1.5 text-red-600 hover:bg-red-50" onClick={() => {
              if (window.confirm('Delete this chat and all its conversations? This cannot be undone.')) void request(`/crm-chat/widgets/${w.id}`, 'DELETE').then((r) => { setNote(r.error ?? 'Chat deleted'); return load(); });
            }}><Trash2 className="h-4 w-4" /></button>
          </div>
          <p>Paste this line into every page of your website, just before the closing body tag:</p>
          <div className="flex items-center gap-2"><code className="min-w-0 flex-1 overflow-x-auto whitespace-nowrap rounded bg-gray-100 px-3 py-2 text-xs text-gray-900">{w.embed}</code>
            <button type="button" className={button} onClick={() => void navigator.clipboard.writeText(w.embed!).then(() => setNote('Copied'), () => setNote('Copy the line by hand'))}><Copy className="h-4 w-4" /> Copy</button></div>
        </section>
      ))}
      {editing ? <WidgetForm key={editing.id ?? 'new'} start={editing} setup={setup} cancel={() => setEditing(null)} saved={() => { setEditing(null); setNote('Saved. Open pages pick it up within five minutes.'); void load(); }} />
        : <button type="button" className={button} onClick={() => setEditing(NEW)}><Plus className="h-4 w-4" /> Add a chat</button>}
    </div>
  );
}

function WidgetForm({ start, setup, cancel, saved }: { start: Widget; setup: Setup; cancel: () => void; saved: () => void }) {
  const [w, setW] = useState(start);
  const [domains, setDomains] = useState(start.domains.join(', '));
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    const { id, name, title, greeting, color, active, ai, about, categoryIds, bookingPageId, dailyLimit } = w;
    const r = await request(`/crm-chat/widgets${id ? `/${id}` : ''}`, id ? 'PUT' : 'POST', { name, title, greeting, color, active, ai, about, categoryIds, bookingPageId, dailyLimit, domains: domains.split(/[\s,]+/).filter(Boolean) });
    setBusy(false);
    if (r.error) setError(r.error); else saved();
  };
  return (
    <form className="space-y-4 rounded-xl border border-gray-200 bg-white p-5 text-sm text-gray-600" onSubmit={(e) => { e.preventDefault(); void save(); }}>
      <div className="grid gap-3 sm:grid-cols-2">
        <label>Name (only you see it)<input required maxLength={100} value={w.name} onChange={(e) => setW({ ...w, name: e.target.value })} className={input} /></label>
        <label>Title of the window<input required maxLength={60} value={w.title} onChange={(e) => setW({ ...w, title: e.target.value })} className={input} /></label>
        <label>Greeting<input required maxLength={500} value={w.greeting} onChange={(e) => setW({ ...w, greeting: e.target.value })} className={input} /></label>
        <label>Colour<input type="color" value={w.color} onChange={(e) => setW({ ...w, color: e.target.value })} className="mt-1 block h-9 w-20 rounded border border-gray-300" /></label>
      </div>
      <label className="flex items-center gap-2"><input type="checkbox" checked={w.ai} onChange={(e) => setW({ ...w, ai: e.target.checked })} /> The AI answers first. Without it, every message goes to your team.</label>
      {w.ai && (
        <>
          <label className="block">What the AI may tell visitors about your company<textarea rows={6} maxLength={8000} value={w.about} onChange={(e) => setW({ ...w, about: e.target.value })} placeholder="What you offer, prices, opening hours, delivery, common questions..." className={input} /></label>
          <fieldset><legend>Knowledge base categories it may use. Choose only what the public may read.</legend>
            {!setup.categories.length && <p className="mt-1 text-gray-500">There are no categories yet.</p>}
            <div className="mt-2 flex flex-wrap gap-x-5 gap-y-1">{setup.categories.map((k) => (
              <label key={k.id} className="flex items-center gap-2"><input type="checkbox" checked={w.categoryIds.includes(k.id)} onChange={(e) => setW({ ...w, categoryIds: e.target.checked ? [...w.categoryIds, k.id] : w.categoryIds.filter((x) => x !== k.id) })} /> {k.name} ({k.articles})</label>
            ))}</div>
          </fieldset>
          <div className="grid gap-3 sm:grid-cols-2">
            <label>Booking page it may offer<select value={w.bookingPageId ?? ''} onChange={(e) => setW({ ...w, bookingPageId: e.target.value || null })} className={input}><option value="">None</option>{setup.bookingPages.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
            <label>AI answers a day, at most<input type="number" required min={0} max={100000} value={w.dailyLimit} onChange={(e) => setW({ ...w, dailyLimit: Number(e.target.value) })} className={input} /></label>
          </div>
        </>
      )}
      <label className="block">Websites that may show it (empty means any)<input value={domains} onChange={(e) => setDomains(e.target.value)} placeholder="example.com, www.example.com" className={input} /></label>
      <label className="flex items-center gap-2"><input type="checkbox" checked={w.active} onChange={(e) => setW({ ...w, active: e.target.checked })} /> Show the chat on the website</label>
      {error && <p role="alert" className="text-red-600">{error}</p>}
      <div className="flex gap-2"><button disabled={busy} className={main}>{busy ? 'Saving...' : 'Save'}</button><button type="button" className={button} onClick={cancel}>Cancel</button></div>
    </form>
  );
}
