'use client';

import { useCallback, useEffect, useState, useTransition } from 'react';
import { CalendarClock, Copy, Plus, Trash2, Video } from 'lucide-react';
import { AccountSignIn } from '@/components/account-sign-in';
import { apiRequest } from '@/lib/api-client';

interface Page {
  id: string; name: string; description?: string; durationMinutes: number; bufferMinutes: number; minNoticeHours: number;
  maxDaysAhead: number; location?: string; active: boolean; bookings: number; url: string;
  availability: { days: number[]; startHour: number; endHour: number; timezone: string };
}
interface Meeting { id: string; subject: string; dueAt: string; durationMinutes?: number; contactName?: string; contactEmail?: string; metadata?: { location?: string } }

interface Calendar { id: string; name: string; provider: string | null; readAt: string | null; lastError: string | null }

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

async function getJson<T>(path: string, fallback: T): Promise<T> {
  try {
    const r = await apiRequest(path, { cache: 'no-store' });
    return r.ok ? ((await r.json()) as T) : fallback;
  } catch {
    return fallback;
  }
}

export function Scheduler() {
  const [pages, setPages] = useState<Page[]>([]);
  const [meetings, setMeetings] = useState<Meeting[]>([]);
  const [calendars, setCalendars] = useState<Calendar[]>([]);
  const [feed, setFeed] = useState({ name: '', url: '' });
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState('Intro call');
  const [duration, setDuration] = useState(30);
  const [buffer, setBuffer] = useState(10);
  const [notice, setNotice] = useState(4);
  const [location, setLocation] = useState('');
  const [days, setDays] = useState<number[]>([1, 2, 3, 4, 5]);
  const [hours, setHours] = useState<[number, number]>([9, 17]);
  const [tz, setTz] = useState(() => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone; } catch { return 'UTC'; } });
  const [message, setMessage] = useState<string | null>(null);
  const [pending, start] = useTransition();

  const load = useCallback(async () => {
    const [p, m, k] = await Promise.all([getJson<Page[]>('/crm-scheduler/pages', []), getJson<Meeting[]>('/crm-scheduler/meetings?days=14', []), getJson<Calendar[]>('/crm-scheduler/calendars', [])]);
    setPages(p); setMeetings(m); setCalendars(k);
  }, []);
  useEffect(() => { void load(); }, [load]);

  const call = (fn: () => Promise<Response>, msg: string) =>
    start(async () => {
      const r = await fn();
      setMessage(r.ok ? msg : (((await r.json().catch(() => ({}))) as { error?: string }).error ?? `Request failed (${r.status})`));
      if (r.ok) await load();
    });

  const create = () => {
    call(() => apiRequest('/crm-scheduler/pages', {
      method: 'POST',
      body: JSON.stringify({ name, durationMinutes: duration, bufferMinutes: buffer, minNoticeHours: notice, location: location || undefined, availability: { days, startHour: hours[0], endHour: hours[1], timezone: tz } }),
    }), 'Booking page created');
    setCreating(false);
  };

  return (
    <div className="space-y-6">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2 text-2xl font-bold text-gray-900"><CalendarClock className="h-6 w-6 text-indigo-600" />Scheduler</h1>
          <p className="text-sm text-gray-500">Share a booking link. Prospects pick a free time, land in the CRM with a meeting on your calendar, and get a calendar invite.</p>
        </div>
        <button onClick={() => setCreating((v) => !v)} className="flex items-center gap-1 rounded-md bg-indigo-600 px-3 py-2 text-sm font-medium text-white hover:bg-indigo-700"><Plus className="h-4 w-4" />New booking page</button>
      </header>
      {message && <p role="status" className="rounded-md bg-indigo-50 px-3 py-2 text-sm text-indigo-700">{message}</p>}

      {creating && (
        <section className="space-y-3 rounded-xl border border-gray-200 bg-white p-5 text-sm">
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="text-gray-600">Name<input value={name} onChange={(e) => setName(e.target.value)} className="mt-1 w-full rounded border border-gray-300 px-2 py-1.5" /></label>
            <label className="text-gray-600">Location or video link<input value={location} onChange={(e) => setLocation(e.target.value)} placeholder="https://meet.example.com/you" className="mt-1 w-full rounded border border-gray-300 px-2 py-1.5" /></label>
          </div>
          <div className="flex flex-wrap gap-4 text-gray-600">
            <label>Length <input type="number" min={5} max={480} step={5} value={duration} onChange={(e) => setDuration(Number(e.target.value))} className="w-16 rounded border border-gray-300 px-1" /> min</label>
            <label>Buffer <input type="number" min={0} max={240} step={5} value={buffer} onChange={(e) => setBuffer(Number(e.target.value))} className="w-16 rounded border border-gray-300 px-1" /> min</label>
            <label>Minimum notice <input type="number" min={0} max={720} value={notice} onChange={(e) => setNotice(Number(e.target.value))} className="w-16 rounded border border-gray-300 px-1" /> hours</label>
          </div>
          <div className="flex flex-wrap items-center gap-3 text-gray-600">
            {DAYS.map((d, i) => (
              <label key={d} className="flex items-center gap-1"><input type="checkbox" checked={days.includes(i)} onChange={(e) => setDays(e.target.checked ? [...days, i].sort() : days.filter((x) => x !== i))} />{d}</label>
            ))}
            <label>from <input aria-label="Start hour" type="number" min={0} max={23} value={hours[0]} onChange={(e) => setHours([Number(e.target.value), hours[1]])} className="w-14 rounded border border-gray-300 px-1" /></label>
            <label>to <input aria-label="End hour" type="number" min={1} max={24} value={hours[1]} onChange={(e) => setHours([hours[0], Number(e.target.value)])} className="w-14 rounded border border-gray-300 px-1" /></label>
            <input aria-label="Timezone" value={tz} onChange={(e) => setTz(e.target.value)} className="w-44 rounded border border-gray-300 px-2" />
          </div>
          <button disabled={pending || !name.trim() || !days.length} onClick={create} className="rounded-md bg-indigo-600 px-3 py-1.5 font-medium text-white disabled:opacity-50">Create</button>
        </section>
      )}

      <div className="grid gap-6 lg:grid-cols-2">
        <section className="rounded-xl border border-gray-200 bg-white p-5">
          <h2 className="mb-3 text-sm font-semibold text-gray-900">Booking pages</h2>
          {!pages.length ? <p className="text-sm text-gray-500">No booking pages yet.</p> : (
            <ul className="divide-y divide-gray-100">
              {pages.map((p) => (
                <li key={p.id} className="flex items-start justify-between gap-3 py-3 text-sm">
                  <div className="min-w-0">
                    <p className="font-medium text-gray-900">{p.name}{!p.active && <span className="ml-2 text-xs text-gray-400">paused</span>}</p>
                    <p className="text-xs text-gray-500">{p.durationMinutes} min · {p.availability.days.map((d) => DAYS[d]).join(', ')} {p.availability.startHour}:00 to {p.availability.endHour}:00 {p.availability.timezone} · {p.bookings} booked</p>
                  </div>
                  <span className="flex shrink-0 gap-1">
                    <button title="Copy booking link" aria-label={`Copy link for ${p.name}`} onClick={() => { void navigator.clipboard?.writeText(p.url); setMessage('Booking link copied'); }} className="rounded p-1.5 hover:bg-gray-100"><Copy className="h-4 w-4" /></button>
                    <button onClick={() => call(() => apiRequest(`/crm-scheduler/pages/${p.id}`, { method: 'PATCH', body: JSON.stringify({ active: !p.active }) }), p.active ? 'Paused' : 'Activated')} className="rounded border border-gray-200 px-2 text-xs hover:bg-gray-50">{p.active ? 'Pause' : 'Activate'}</button>
                    <button aria-label={`Delete ${p.name}`} onClick={() => call(() => apiRequest(`/crm-scheduler/pages/${p.id}`, { method: 'DELETE' }), 'Deleted')} className="rounded p-1.5 text-red-600 hover:bg-red-50"><Trash2 className="h-4 w-4" /></button>
                  </span>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="rounded-xl border border-gray-200 bg-white p-5">
          <h2 className="mb-3 text-sm font-semibold text-gray-900">Upcoming meetings (14 days)</h2>
          {!meetings.length ? <p className="text-sm text-gray-500">Nothing booked yet.</p> : (
            <ul className="divide-y divide-gray-100">
              {meetings.map((m) => (
                <li key={m.id} className="py-2 text-sm">
                  <p className="text-gray-900">{new Date(m.dueAt).toLocaleString([], { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })} · {m.durationMinutes ?? 30} min</p>
                  <p className="text-xs text-gray-500">{m.subject}{m.contactEmail ? ` · ${m.contactEmail}` : ''}</p>
                  {m.metadata?.location?.startsWith('http') && <a href={m.metadata.location} target="_blank" rel="noopener noreferrer" className="mt-1 inline-flex items-center gap-1 text-xs text-indigo-600"><Video className="h-3 w-3" />Join</a>}
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>

      <section className="space-y-4 rounded-xl border border-gray-200 bg-white p-5">
        <div>
          <h2 className="text-sm font-semibold text-gray-900">Your calendars</h2>
          <p className="text-sm text-gray-500">Times when you are busy there are not offered on your booking pages. Veska keeps only the times, not what the events are.</p>
        </div>
        {calendars.length > 0 && (
          <ul className="divide-y divide-gray-100">
            {calendars.map((k) => (
              <li key={k.id} className="flex items-center justify-between gap-3 py-2 text-sm">
                <div className="min-w-0">
                  <p className="truncate font-medium text-gray-900">{k.name}</p>
                  <p className="text-xs text-gray-500">{k.readAt ? `Last read ${new Date(k.readAt).toLocaleString()}` : 'Not read yet'}{k.provider && ' · new bookings are added to it'}</p>
                  {k.lastError && <p className="text-xs text-red-600">{k.lastError}{k.readAt && ' The last known times still count.'}</p>}
                </div>
                <span className="flex shrink-0 gap-1">
                  <button disabled={pending} onClick={() => call(() => apiRequest(`/crm-scheduler/calendars/${k.id}/refresh`, { method: 'POST' }), 'Calendar read')} className="rounded border border-gray-200 px-2 py-1 text-xs hover:bg-gray-50">Read now</button>
                  <button disabled={pending} aria-label={`Disconnect ${k.name}`} onClick={() => call(() => apiRequest(`/crm-scheduler/calendars/${k.id}`, { method: 'DELETE' }), 'Calendar disconnected')} className="rounded p-1.5 text-red-600 hover:bg-red-50"><Trash2 className="h-4 w-4" /></button>
                </span>
              </li>
            ))}
          </ul>
        )}
        <AccountSignIn calendar />
        <form className="flex flex-wrap items-end gap-2 text-sm text-gray-600" onSubmit={(e) => {
          e.preventDefault();
          call(async () => {
            const r = await apiRequest('/crm-scheduler/calendars', { method: 'POST', body: JSON.stringify({ ...feed, timezone: tz }) });
            if (r.ok) setFeed({ name: '', url: '' });
            return r;
          }, 'Calendar connected');
        }}>
          <label>Name<input value={feed.name} placeholder="Work" onChange={(e) => setFeed({ ...feed, name: e.target.value })} className="mt-1 block w-32 rounded border border-gray-300 px-2 py-1.5" /></label>
          <label className="min-w-0 flex-1">Private calendar address (iCal)<input required type="password" autoComplete="off" value={feed.url} placeholder="https://calendar.google.com/calendar/ical/..." onChange={(e) => setFeed({ ...feed, url: e.target.value })} className="mt-1 block w-full rounded border border-gray-300 px-2 py-1.5" /></label>
          <button disabled={pending || !feed.url} className="rounded-md bg-indigo-600 px-3 py-2 font-medium text-white disabled:opacity-50">Connect</button>
        </form>
        <p className="text-xs text-gray-500">Works with Google, Outlook, iCloud and most other calendars. In Google Calendar it is under Settings, your calendar, Secret address in iCal format. Google updates that address with some delay, so signing in is more exact.</p>
      </section>
    </div>
  );
}
