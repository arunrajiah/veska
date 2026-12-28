'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { Phone, PhoneIncoming, PhoneMissed, PhoneOutgoing, Trash2 } from 'lucide-react';
import { apiRequest } from '@/lib/api-client';

interface Line { accountSid: string; number: string; countryCode: string; record: boolean; answer: boolean; forwardTo: string | null; language: string; recordNotice: string; greeting: string }
interface Settings { line: Line | null; myPhone: string | null; twilioFromWhatsApp: boolean; transcripts: boolean; publicAddress: boolean }
interface Call {
  id: string; contactId: string | null; contactName: string | null; direction: 'in' | 'out'; number: string; status: string; error: string | null;
  startedAt: string; seconds: number; recorded: boolean; transcriptState: string; summary: string | null; transcript?: string | null;
}

const LABEL: Record<string, string> = {
  dialing: 'Starting', ringing: 'Ringing', talking: 'In a call', completed: 'Answered', no_answer: 'No answer', busy: 'Busy', canceled: 'Not connected', failed: 'Failed', missed: 'Missed', voicemail: 'Voicemail',
};
const input = 'mt-1 block w-full rounded border border-gray-300 px-2 py-1.5';
const button = 'rounded-md border border-gray-300 px-3 py-1.5 text-sm text-gray-700 hover:bg-gray-50 disabled:opacity-50';
const main = 'rounded-md bg-indigo-600 px-3 py-2 text-sm font-medium text-white disabled:opacity-50';
const length = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;

async function request<T>(path: string, method = 'GET', body?: object): Promise<{ data?: T; error?: string }> {
  const r = await apiRequest(path, { method, cache: 'no-store', ...(body ? { body: JSON.stringify(body) } : {}) }).catch(() => null);
  const d = ((await r?.json().catch(() => ({}))) ?? {}) as T & { error?: unknown };
  return r?.ok ? { data: d } : { error: typeof d.error === 'string' ? d.error : 'That did not work. Try again.' };
}

export function Calls() {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [calls, setCalls] = useState<Call[] | null>(null);
  const [more, setMore] = useState(false);
  const [filter, setFilter] = useState<'all' | 'mine' | 'missed'>('all');
  const [offset, setOffset] = useState(0);
  const [phone, setPhone] = useState('');
  const [message, setMessage] = useState('');
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const q = filter === 'all' ? '' : `&${filter}=true`;
    const [s, c] = await Promise.all([request<Settings>('/crm-calls/settings'), request<{ calls: Call[]; more: boolean }>(`/crm-calls?limit=50&offset=${offset}${q}`)]);
    if (s.data) { setSettings(s.data); setPhone((p) => p || (s.data!.myPhone ?? '')); }
    setCalls(c.data?.calls ?? null);
    setMore(c.data?.more ?? false);
    if (s.error ?? c.error) setMessage((s.error ?? c.error)!);
  }, [filter, offset]);
  useEffect(() => { void load(); }, [load]);

  const act = async (path: string, method: string, body: object | undefined, done: string) => {
    setBusy(true);
    const r = await request(path, method, body);
    setBusy(false);
    setMessage(r.error ?? done);
    if (!r.error) await load();
    return !r.error;
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="flex items-center gap-2 text-xl font-semibold text-gray-900"><Phone className="h-5 w-5 text-indigo-600" /> Calls</h1>
        <p className="text-sm text-gray-500">Call contacts from their page. Veska rings your phone first, then connects them. Every call lands on the timeline.</p>
      </div>
      {message && <p role="status" className="rounded-md border border-gray-200 bg-gray-50 px-3 py-2 text-sm text-gray-700">{message}</p>}

      {settings && (
        <section className="space-y-4 rounded-xl border border-gray-200 bg-white p-5 text-sm text-gray-600">
          <div className="flex flex-wrap items-end gap-3">
            <form className="flex items-end gap-2" onSubmit={(e) => { e.preventDefault(); void act('/crm-calls/my-phone', 'PUT', { phone }, phone ? 'Your phone number is saved' : 'Your phone number is removed'); }}>
              <label>Phone you answer yourself<input type="tel" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="+44 7700 900000" className={input} /></label>
              <button disabled={busy} className={button}>Save</button>
            </form>
            <div className="ml-auto text-right">
              <p>{settings.line ? <>Company number <strong className="text-gray-900">{settings.line.number}</strong></> : 'No company number yet'}</p>
              <button type="button" className="text-indigo-600 hover:underline" onClick={() => setEditing(!editing)}>{editing ? 'Close settings' : settings.line ? 'Change settings' : 'Set up calling'}</button>
            </div>
          </div>
          {editing && <LineForm settings={settings} busy={busy} save={async (b) => { if (await act('/crm-calls/settings', 'PUT', b, 'Calling is set up')) setEditing(false); }}
            remove={() => { if (window.confirm('Remove the phone number? Past calls stay, but their recordings can no longer be played.')) void act('/crm-calls/settings', 'DELETE', undefined, 'Phone number removed').then((ok) => { if (ok) setEditing(false); }); }} />}
        </section>
      )}

      <section className="rounded-xl border border-gray-200 bg-white">
        <div className="flex gap-1 border-b border-gray-100 px-4 py-2">
          {(['all', 'mine', 'missed'] as const).map((f) => (
            <button key={f} type="button" aria-pressed={f === filter} onClick={() => { setFilter(f); setOffset(0); }} className={`rounded px-3 py-1 text-sm ${f === filter ? 'bg-gray-100 font-medium text-gray-900' : 'text-gray-500 hover:text-gray-900'}`}>
              {f === 'all' ? 'All' : f === 'mine' ? 'Mine' : 'Missed'}
            </button>
          ))}
          <button type="button" className="ml-auto text-sm text-gray-500 hover:text-gray-900" onClick={() => void load()}>Refresh</button>
        </div>
        {!calls?.length && <p className="px-5 py-8 text-center text-sm text-gray-500">{calls ? 'No calls here yet.' : message ? 'The calls could not be loaded.' : 'Loading...'}</p>}
        <ul className="divide-y divide-gray-100">{calls?.map((c) => <CallRow key={c.id} call={c} busy={busy} act={act} />)}</ul>
        {(more || offset > 0) && (
          <div className="flex justify-end gap-2 border-t border-gray-100 px-4 py-2">
            <button type="button" className={button} disabled={!offset} onClick={() => setOffset(offset - 50)}>Newer</button>
            <button type="button" className={button} disabled={!more} onClick={() => setOffset(offset + 50)}>Older</button>
          </div>
        )}
      </section>
    </div>
  );
}

function CallRow({ call, busy, act }: { call: Call; busy: boolean; act: (p: string, m: string, b: object | undefined, d: string) => Promise<boolean> }) {
  const [open, setOpen] = useState(false);
  const [transcript, setTranscript] = useState<string | null>(null);
  const [name, setName] = useState('');
  const Icon = call.status === 'missed' || call.status === 'voicemail' ? PhoneMissed : call.direction === 'in' ? PhoneIncoming : PhoneOutgoing;
  const toggle = () => {
    if (!open && call.transcriptState === 'done' && transcript === null) void request<Call>(`/crm-calls/${call.id}`).then((r) => setTranscript(r.data?.transcript ?? ''));
    setOpen(!open);
  };
  return (
    <li className="px-5 py-3 text-sm">
      <button type="button" aria-expanded={open} onClick={toggle} className="flex w-full items-center gap-3 text-left">
        <Icon className={`h-4 w-4 shrink-0 ${Icon === PhoneMissed ? 'text-red-600' : 'text-gray-500'}`} />
        <span className="min-w-0 flex-1 truncate"><span className="font-medium text-gray-900">{call.contactName ?? (call.number === 'unknown' ? 'Hidden number' : call.number)}</span> <span className="text-gray-500">{LABEL[call.status] ?? call.status}</span></span>
        {call.seconds > 0 && <span className="tabular-nums text-gray-500">{length(call.seconds)}</span>}
        <span className="text-xs text-gray-500">{new Date(call.startedAt).toLocaleString()}</span>
      </button>
      {open && (
        <div className="mt-3 space-y-3 pl-7 text-gray-700">
          {call.error && <p className="text-red-600">{call.error}</p>}
          {call.contactId ? <Link href={`/dashboard/crm/contacts/${call.contactId}`} className="text-indigo-600 hover:underline">Open contact</Link> : call.number !== 'unknown' && (
            <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); void act(`/crm-calls/${call.id}`, 'PATCH', { newContactName: name }, 'Contact added'); }}>
              <input aria-label="Name of the caller" required value={name} onChange={(e) => setName(e.target.value)} placeholder="Name of the caller" className="rounded border border-gray-300 px-2 py-1.5" />
              <button disabled={busy} className={button}>Add as lead</button>
            </form>
          )}
          {call.recorded && <audio controls preload="none" src={`/api/veska/crm-calls/${call.id}/recording`} className="w-full max-w-md" />}
          {(call.transcriptState === 'waiting' || call.transcriptState === 'working') && <p className="text-gray-500">The transcript is being written.</p>}
          {call.transcriptState === 'failed' && <p className="text-gray-500">The recording could not be transcribed.</p>}
          {call.summary && <p className="whitespace-pre-wrap">{call.summary}</p>}
          {transcript && <details><summary className="cursor-pointer text-gray-500">Transcript</summary><p className="mt-2 whitespace-pre-wrap">{transcript}</p></details>}
          <button type="button" disabled={busy} className="inline-flex items-center gap-1 text-red-600 hover:underline" onClick={() => { if (window.confirm('Delete this call and its recording? This cannot be undone.')) void act(`/crm-calls/${call.id}`, 'DELETE', undefined, 'Call deleted'); }}><Trash2 className="h-3.5 w-3.5" /> Delete call</button>
        </div>
      )}
    </li>
  );
}

function LineForm({ settings, busy, save, remove }: { settings: Settings; busy: boolean; save: (b: object) => Promise<void>; remove: () => void }) {
  const l = settings.line;
  const [f, setF] = useState({
    accountSid: l?.accountSid ?? '', authToken: '', number: l?.number ?? '', countryCode: l?.countryCode ?? '', record: l?.record ?? false, answer: l?.answer ?? false,
    forwardTo: l?.forwardTo ?? '', language: l?.language ?? 'en-US', recordNotice: l?.recordNotice ?? 'This call is recorded.',
    greeting: l?.greeting ?? 'Nobody can take your call right now. Please leave a message after the tone.',
  });
  const text = (k: 'accountSid' | 'authToken' | 'number' | 'countryCode' | 'forwardTo' | 'language' | 'recordNotice' | 'greeting') => ({
    value: f[k], onChange: (e: React.ChangeEvent<HTMLInputElement>) => setF({ ...f, [k]: e.target.value }), className: input,
  });
  const optional = !!l || settings.twilioFromWhatsApp;
  return (
    <form className="space-y-4 border-t border-gray-100 pt-4" onSubmit={(e) => { e.preventDefault(); void save(f); }}>
      {!settings.publicAddress && <p role="alert" className="text-red-600">Calling needs a public https address for this server. Set API_PUBLIC_URL first.</p>}
      <p>Uses your own Twilio account, which charges for the number and for each minute. {settings.twilioFromWhatsApp && 'Leave the account fields empty to use the account of your WhatsApp channel.'}</p>
      <div className="grid gap-3 sm:grid-cols-2">
        <label>Account SID<input {...text('accountSid')} required={!optional} autoComplete="off" placeholder="AC..." /></label>
        <label>Auth token<input {...text('authToken')} required={!optional} type="password" autoComplete="new-password" placeholder={l ? 'Saved. Fill in only to change it.' : ''} /></label>
        <label>Twilio phone number<input {...text('number')} required type="tel" placeholder="+1 415 555 0100" /></label>
        <label>Country code for numbers without one<input {...text('countryCode')} required inputMode="numeric" placeholder="1" /></label>
      </div>
      <label className="flex items-start gap-2"><input type="checkbox" className="mt-1" checked={f.answer} onChange={(e) => setF({ ...f, answer: e.target.checked })} /><span>Take incoming calls. Veska becomes the call handler of this Twilio number and replaces what was set there before.</span></label>
      {f.answer && (
        <div className="grid gap-3 sm:grid-cols-2">
          <label>Phone that rings when the caller has no owner<input {...text('forwardTo')} type="tel" placeholder="Empty: straight to voicemail" /></label>
          <label>Voicemail greeting<input {...text('greeting')} required /></label>
        </div>
      )}
      <label className="flex items-start gap-2"><input type="checkbox" className="mt-1" checked={f.record} onChange={(e) => setF({ ...f, record: e.target.checked })} /><span>Record calls. The other person hears the notice first. Check whether the law where you and your customers are needs their consent.</span></label>
      <div className="grid gap-3 sm:grid-cols-2">
        {f.record && <label>Notice<input {...text('recordNotice')} required /></label>}
        <label>Language of the voice<input {...text('language')} required placeholder="en-US" /></label>
      </div>
      <p className="text-xs text-gray-500">{settings.transcripts ? 'Recordings and voicemails are transcribed and summarised, and follow-up tasks are created.' : 'Transcripts are off on this server. An administrator can add them: see Calling in SELF_HOSTING.md.'}</p>
      <div className="flex gap-2"><button disabled={busy || !settings.publicAddress} className={main}>{busy ? 'Checking with Twilio...' : 'Save'}</button>{l && <button type="button" disabled={busy} className={button} onClick={remove}>Remove number</button>}</div>
    </form>
  );
}
