'use client';

import { useCallback, useEffect, useState, useTransition } from 'react';
import { Mail, MessageCircle, Phone, ListChecks, Smartphone, Plus, Trash2, Play, Pause, Square, Users, Repeat } from 'lucide-react';
import { apiRequest } from '@/lib/api-client';

type StepType = 'email' | 'whatsapp' | 'sms' | 'call' | 'task';
interface Step { type: StepType; delayDays: number; subject?: string | null; body?: string | null }
interface Sequence {
  id: string; name: string; description?: string | null; active: boolean; stopOnReply: boolean;
  stepCount: number; enrolled: number; activeEnrollments: number; completed: number; replied: number; meetings: number;
  unsubscribed: number; replyRate: number | null; steps?: Step[];
  sendWindow?: { days: number[]; startHour: number; endHour: number; timezone: string };
}
interface Template { key: string; name: string; description: string; steps: Step[] }
interface Enrollment { id: string; contactName: string; contactEmail?: string; status: string; currentStep: number; nextRunAt?: string; stoppedReason?: string }
interface ContactRec { id: string; data: { name: string; email?: string; company?: string; do_not_contact?: boolean } }

const ICON: Record<StepType, typeof Mail> = { email: Mail, whatsapp: MessageCircle, sms: Smartphone, call: Phone, task: ListChecks };
const STATUS_BADGE: Record<string, string> = {
  active: 'bg-green-100 text-green-700', paused: 'bg-yellow-100 text-yellow-800',
  completed: 'bg-gray-100 text-gray-600', stopped: 'bg-red-100 text-red-700',
};
const REASON: Record<string, string> = {
  replied: 'Replied', meeting_booked: 'Meeting booked', do_not_contact: 'Unsubscribed', missing_email: 'No email',
  missing_phone: 'No phone', delivery_failed: 'Delivery failed', manual: 'Stopped manually',
};
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

async function getJson<T>(path: string, fallback: T): Promise<T> {
  try {
    const r = await apiRequest(path, { cache: 'no-store' });
    return r.ok ? ((await r.json()) as T) : fallback;
  } catch {
    return fallback;
  }
}

const blankStep = (): Step => ({ type: 'email', delayDays: 0, subject: '', body: '' });

function StepEditor({ steps, onChange }: { steps: Step[]; onChange: (s: Step[]) => void }) {
  const set = (i: number, patch: Partial<Step>) => onChange(steps.map((s, j) => (j === i ? { ...s, ...patch } : s)));
  return (
    <div className="space-y-3">
      {steps.map((s, i) => (
        <div key={i} className="rounded-lg border border-gray-200 p-3">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs font-semibold text-gray-500">Step {i + 1}</span>
            <select aria-label={`Step ${i + 1} type`} value={s.type} onChange={(e) => set(i, { type: e.target.value as StepType })} className="rounded border border-gray-300 px-2 py-1 text-sm">
              <option value="email">Email</option><option value="whatsapp">WhatsApp</option><option value="sms">SMS</option>
              <option value="call">Call task</option><option value="task">To-do task</option>
            </select>
            <label className="flex items-center gap-1 text-sm text-gray-600">
              wait
              <input aria-label={`Step ${i + 1} delay in days`} type="number" min={0} max={365} step={0.5} value={s.delayDays} onChange={(e) => set(i, { delayDays: Number(e.target.value) })} className="w-16 rounded border border-gray-300 px-2 py-1" />
              days {i === 0 ? 'after enrolling' : 'after previous step'}
            </label>
            <button type="button" aria-label={`Remove step ${i + 1}`} onClick={() => onChange(steps.filter((_, j) => j !== i))} className="ml-auto rounded p-1 text-gray-400 hover:bg-gray-100 hover:text-red-600"><Trash2 className="h-4 w-4" /></button>
          </div>
          {s.type !== 'whatsapp' && s.type !== 'sms' && (
            <input aria-label={`Step ${i + 1} subject`} value={s.subject ?? ''} onChange={(e) => set(i, { subject: e.target.value })} placeholder={s.type === 'email' ? 'Subject, e.g. Quick question for {{first_name}}' : 'Task title, e.g. Call {{name}}'} className="mt-2 w-full rounded border border-gray-300 px-2 py-1.5 text-sm" />
          )}
          {s.type !== 'call' && s.type !== 'task' && (
            <textarea aria-label={`Step ${i + 1} message`} value={s.body ?? ''} onChange={(e) => set(i, { body: e.target.value })} rows={3} placeholder="Message. Use {{first_name}}, {{company}}, {{sender_name}}, or {{first_name | there}} for a fallback." className="mt-2 w-full rounded border border-gray-300 px-2 py-1.5 text-sm" />
          )}
        </div>
      ))}
      <button type="button" onClick={() => onChange([...steps, { ...blankStep(), delayDays: steps.length ? 2 : 0 }])} className="flex items-center gap-1 text-sm font-medium text-indigo-600 hover:text-indigo-800"><Plus className="h-4 w-4" />Add step</button>
    </div>
  );
}

export function Sequences() {
  const [sequences, setSequences] = useState<Sequence[]>([]);
  const [templates, setTemplates] = useState<Template[]>([]);
  const [selected, setSelected] = useState<Sequence | null>(null);
  const [enrollments, setEnrollments] = useState<Enrollment[]>([]);
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState('');
  const [steps, setSteps] = useState<Step[]>([blankStep()]);
  const [tz, setTz] = useState(() => {
    try { return Intl.DateTimeFormat().resolvedOptions().timeZone; } catch { return 'UTC'; }
  });
  const [days, setDays] = useState<number[]>([1, 2, 3, 4, 5]);
  const [hours, setHours] = useState<[number, number]>([9, 17]);
  const [contactQuery, setContactQuery] = useState('');
  const [contacts, setContacts] = useState<ContactRec[]>([]);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [message, setMessage] = useState<string | null>(null);
  const [pending, start] = useTransition();

  const load = useCallback(async () => {
    const [s, t] = await Promise.all([getJson<Sequence[]>('/crm-sequences', []), getJson<Template[]>('/crm-sequences/templates', [])]);
    setSequences(s);
    setTemplates(t);
  }, []);

  const open = useCallback(async (id: string) => {
    const [s, e] = await Promise.all([getJson<Sequence | null>(`/crm-sequences/${id}`, null), getJson<Enrollment[]>(`/crm-sequences/${id}/enrollments`, [])]);
    setSelected(s);
    setEnrollments(e);
    setPicked(new Set());
  }, []);

  useEffect(() => { void load(); }, [load]);

  useEffect(() => {
    if (!selected) return;
    const t = setTimeout(async () => {
      setContacts(await getJson<ContactRec[]>(`/crm/contacts?limit=50${contactQuery ? `&q=${encodeURIComponent(contactQuery)}` : ''}`, []));
    }, 250);
    return () => clearTimeout(t);
  }, [contactQuery, selected]);

  const call = (fn: () => Promise<Response>, after: (r: Response) => Promise<void> | void) =>
    start(async () => {
      const r = await fn();
      if (!r.ok) {
        const err = (await r.json().catch(() => ({}))) as { error?: string };
        setMessage(err.error ?? `Request failed (${r.status})`);
        return;
      }
      await after(r);
    });

  const create = (body: Record<string, unknown>) =>
    call(() => apiRequest('/crm-sequences', { method: 'POST', body: JSON.stringify({ ...body, sendWindow: { days, startHour: hours[0], endHour: hours[1], timezone: tz } }) }), async (r) => {
      const s = (await r.json()) as Sequence;
      setCreating(false); setName(''); setSteps([blankStep()]); setMessage(`Created "${s.name}"`);
      await load(); await open(s.id);
    });

  const enroll = () =>
    selected && call(() => apiRequest(`/crm-sequences/${selected.id}/enroll`, { method: 'POST', body: JSON.stringify({ contactIds: [...picked] }) }), async (r) => {
      const res = (await r.json()) as { enrolled: number; skipped: { reason: string }[] };
      const reasons = res.skipped.reduce<Record<string, number>>((m, s) => ({ ...m, [s.reason]: (m[s.reason] ?? 0) + 1 }), {});
      const skippedText = Object.entries(reasons).map(([k, v]) => `${v} ${k.replace(/_/g, ' ')}`).join(', ');
      setMessage(`Enrolled ${res.enrolled}${skippedText ? `. Skipped: ${skippedText}` : ''}`);
      await open(selected.id); await load();
    });

  const control = (eid: string, action: 'pause' | 'resume' | 'stop') =>
    selected && call(() => apiRequest(`/crm-sequences/enrollments/${eid}/${action}`, { method: 'POST' }), async () => { await open(selected.id); await load(); });

  const toggleActive = (s: Sequence) =>
    call(() => apiRequest(`/crm-sequences/${s.id}`, { method: 'PATCH', body: JSON.stringify({ active: !s.active }) }), async () => { await load(); if (selected?.id === s.id) await open(s.id); });

  return (
    <div className="space-y-6">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2 text-2xl font-bold text-gray-900"><Repeat className="h-6 w-6 text-indigo-600" />Sequences</h1>
          <p className="text-sm text-gray-500">Automated follow-ups by email, WhatsApp, calls and tasks. Sequences stop on their own when a contact replies, books a meeting or unsubscribes.</p>
        </div>
        <button onClick={() => setCreating((v) => !v)} className="flex items-center gap-1 rounded-md bg-indigo-600 px-3 py-2 text-sm font-medium text-white hover:bg-indigo-700"><Plus className="h-4 w-4" />New sequence</button>
      </header>
      {message && <p role="status" className="rounded-md bg-indigo-50 px-3 py-2 text-sm text-indigo-700">{message}</p>}

      {creating && (
        <section className="space-y-4 rounded-xl border border-gray-200 bg-white p-5">
          <div>
            <h2 className="mb-2 text-sm font-semibold text-gray-900">Start from a template</h2>
            <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
              {templates.map((t) => (
                <button key={t.key} disabled={pending} onClick={() => create({ templateKey: t.key })} className="rounded-lg border border-gray-200 p-3 text-left hover:border-indigo-300 hover:bg-indigo-50">
                  <p className="text-sm font-medium text-gray-900">{t.name}</p>
                  <p className="mt-1 text-xs text-gray-500">{t.description}</p>
                  <p className="mt-2 flex gap-1">{t.steps.map((s, i) => { const I = ICON[s.type]; return <I key={i} className="h-3.5 w-3.5 text-gray-400" />; })}</p>
                </button>
              ))}
            </div>
          </div>
          <div className="border-t border-gray-100 pt-4">
            <h2 className="mb-2 text-sm font-semibold text-gray-900">Or build your own</h2>
            <input aria-label="Sequence name" value={name} onChange={(e) => setName(e.target.value)} placeholder="Sequence name" className="mb-3 w-full rounded border border-gray-300 px-2 py-1.5 text-sm" />
            <StepEditor steps={steps} onChange={setSteps} />
          </div>
          <div className="flex flex-wrap items-center gap-3 border-t border-gray-100 pt-4 text-sm text-gray-600">
            <span className="font-medium text-gray-900">Send window</span>
            {DAYS.map((d, i) => (
              <label key={d} className="flex items-center gap-1">
                <input type="checkbox" checked={days.includes(i)} onChange={(e) => setDays(e.target.checked ? [...days, i].sort() : days.filter((x) => x !== i))} />{d}
              </label>
            ))}
            <label className="flex items-center gap-1">from <input aria-label="Start hour" type="number" min={0} max={23} value={hours[0]} onChange={(e) => setHours([Number(e.target.value), hours[1]])} className="w-14 rounded border border-gray-300 px-1 py-0.5" /></label>
            <label className="flex items-center gap-1">to <input aria-label="End hour" type="number" min={1} max={24} value={hours[1]} onChange={(e) => setHours([hours[0], Number(e.target.value)])} className="w-14 rounded border border-gray-300 px-1 py-0.5" /></label>
            <input aria-label="Timezone" value={tz} onChange={(e) => setTz(e.target.value)} className="w-44 rounded border border-gray-300 px-2 py-0.5" />
            <button disabled={pending || !name.trim()} onClick={() => create({ name, steps })} className="ml-auto rounded-md bg-indigo-600 px-3 py-1.5 text-sm font-medium text-white disabled:opacity-50">Create sequence</button>
          </div>
        </section>
      )}

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.3fr)]">
        <section className="rounded-xl border border-gray-200 bg-white">
          {!sequences.length ? (
            <p className="p-5 text-sm text-gray-500">No sequences yet. Create one from a template to start following up automatically.</p>
          ) : (
            <ul className="divide-y divide-gray-100">
              {sequences.map((s) => (
                <li key={s.id}>
                  <button onClick={() => open(s.id)} className={`w-full p-4 text-left hover:bg-gray-50 ${selected?.id === s.id ? 'bg-indigo-50' : ''}`}>
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate text-sm font-medium text-gray-900">{s.name}</span>
                      <span className={`rounded-full px-2 py-0.5 text-xs ${s.active ? 'bg-green-100 text-green-700' : 'bg-gray-100 text-gray-500'}`}>{s.active ? 'Active' : 'Paused'}</span>
                    </div>
                    <p className="mt-1 text-xs text-gray-500">{s.stepCount} steps · {s.activeEnrollments} in progress · {s.enrolled} enrolled · {s.replyRate != null ? `${s.replyRate}% replied` : 'no replies yet'}</p>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>

        {selected && (
          <section className="space-y-5 rounded-xl border border-gray-200 bg-white p-5">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div>
                <h2 className="text-lg font-semibold text-gray-900">{selected.name}</h2>
                {selected.description && <p className="text-sm text-gray-500">{selected.description}</p>}
                {selected.sendWindow && (
                  <p className="mt-1 text-xs text-gray-500">Sends {selected.sendWindow.days.map((d) => DAYS[d]).join(', ')}, {selected.sendWindow.startHour}:00 to {selected.sendWindow.endHour}:00 {selected.sendWindow.timezone}</p>
                )}
              </div>
              <div className="flex gap-2">
                <button disabled={pending} onClick={() => toggleActive(selected)} className="rounded border border-gray-200 px-2 py-1 text-xs hover:bg-gray-50">{selected.active ? 'Pause sequence' : 'Activate'}</button>
                <button disabled={pending} onClick={() => call(() => apiRequest(`/crm-sequences/${selected.id}`, { method: 'DELETE' }), async () => { setSelected(null); await load(); })} className="rounded border border-gray-200 px-2 py-1 text-xs text-red-600 hover:bg-red-50">Delete</button>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2 text-center text-xs sm:grid-cols-4">
              {[['Enrolled', selected.enrolled], ['Replied', selected.replied], ['Meetings', selected.meetings], ['Unsubscribed', selected.unsubscribed]].map(([l, v]) => (
                <div key={l} className="rounded-lg bg-gray-50 p-2"><p className="text-gray-500">{l}</p><p className="text-lg font-semibold text-gray-900">{v}</p></div>
              ))}
            </div>

            <ol className="space-y-2">
              {selected.steps?.map((s, i) => {
                const I = ICON[s.type];
                return (
                  <li key={i} className="flex gap-3 text-sm">
                    <I className="mt-0.5 h-4 w-4 shrink-0 text-indigo-600" />
                    <div className="min-w-0">
                      <p className="text-xs text-gray-500">Step {i + 1} · {s.type} · {i === 0 ? `${s.delayDays} days after enrolling` : `${s.delayDays} days later`}</p>
                      <p className="truncate text-gray-900">{s.subject || s.body}</p>
                    </div>
                  </li>
                );
              })}
            </ol>

            <div className="border-t border-gray-100 pt-4">
              <h3 className="mb-2 flex items-center gap-1 text-sm font-semibold text-gray-900"><Users className="h-4 w-4" />Enroll contacts</h3>
              <input aria-label="Search contacts" value={contactQuery} onChange={(e) => setContactQuery(e.target.value)} placeholder="Search contacts" className="mb-2 w-full rounded border border-gray-300 px-2 py-1.5 text-sm" />
              <ul className="max-h-48 overflow-y-auto rounded border border-gray-100">
                {contacts.map((c) => (
                  <li key={c.id}>
                    <label className={`flex items-center gap-2 px-2 py-1.5 text-sm ${c.data.do_not_contact ? 'text-gray-400' : ''}`}>
                      <input type="checkbox" disabled={c.data.do_not_contact} checked={picked.has(c.id)} onChange={(e) => { const n = new Set(picked); if (e.target.checked) n.add(c.id); else n.delete(c.id); setPicked(n); }} />
                      <span className="truncate">{c.data.name}<span className="text-gray-400"> · {c.data.email ?? 'no email'}{c.data.company ? ` · ${c.data.company}` : ''}{c.data.do_not_contact ? ' · unsubscribed' : ''}</span></span>
                    </label>
                  </li>
                ))}
              </ul>
              <button disabled={!picked.size || pending || !selected.active} onClick={enroll} className="mt-2 rounded-md bg-indigo-600 px-3 py-1.5 text-sm font-medium text-white disabled:opacity-50">Enroll {picked.size || ''}</button>
            </div>

            <div className="border-t border-gray-100 pt-4">
              <h3 className="mb-2 text-sm font-semibold text-gray-900">Enrollments</h3>
              {!enrollments.length ? <p className="text-sm text-gray-500">Nobody enrolled yet.</p> : (
                <ul className="divide-y divide-gray-100">
                  {enrollments.map((e) => (
                    <li key={e.id} className="flex items-center justify-between gap-2 py-2 text-sm">
                      <div className="min-w-0">
                        <p className="truncate text-gray-900">{e.contactName}</p>
                        <p className="text-xs text-gray-500">
                          {e.status === 'active' || e.status === 'paused'
                            ? `Step ${e.currentStep + 1}${e.nextRunAt ? `, next ${new Date(e.nextRunAt).toLocaleString()}` : ''}`
                            : (e.stoppedReason ? REASON[e.stoppedReason] ?? e.stoppedReason : 'Finished all steps')}
                        </p>
                      </div>
                      <span className="flex shrink-0 items-center gap-1">
                        <span className={`rounded-full px-2 py-0.5 text-xs ${STATUS_BADGE[e.status] ?? ''}`}>{e.status}</span>
                        {e.status === 'active' && <button aria-label="Pause enrollment" onClick={() => control(e.id, 'pause')} className="rounded p-1 hover:bg-gray-100"><Pause className="h-3.5 w-3.5" /></button>}
                        {e.status === 'paused' && <button aria-label="Resume enrollment" onClick={() => control(e.id, 'resume')} className="rounded p-1 hover:bg-gray-100"><Play className="h-3.5 w-3.5" /></button>}
                        {(e.status === 'active' || e.status === 'paused') && <button aria-label="Stop enrollment" onClick={() => control(e.id, 'stop')} className="rounded p-1 hover:bg-gray-100"><Square className="h-3.5 w-3.5" /></button>}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </section>
        )}
      </div>
    </div>
  );
}
