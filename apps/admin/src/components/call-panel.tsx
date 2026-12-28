'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { Phone } from 'lucide-react';
import { apiRequest } from '@/lib/api-client';

interface Call { id: string; status: string; error: string | null; endedAt: string | null; seconds: number }
const TEXT: Record<string, string> = {
  dialing: 'Your phone is ringing. Answer it and press any key.', ringing: 'Calling the contact...', talking: 'In a call', completed: 'Call ended',
  no_answer: 'No answer', busy: 'The line was busy', canceled: 'You did not pick up', failed: 'The call failed',
};

/** Starts a call to a contact, or to the contact of a deal, and follows it to the end. */
export function CallPanel({ contactId, dealId }: { contactId?: string; dealId?: string }) {
  const [call, setCall] = useState<Call | null>(null);
  const [message, setMessage] = useState('');
  const [setup, setSetup] = useState(false);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const running = !!call && !call.endedAt;

  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => {
      void apiRequest(`/crm-calls/${call.id}`).then(async (r) => { if (r.ok) setCall((await r.json()) as Call); }).catch(() => undefined);
    }, 3000);
    return () => clearInterval(timer);
  }, [running, call?.id]);

  const send = async (path: string, method: string, body: object) => {
    setBusy(true);
    setMessage('');
    setSetup(false);
    const r = await apiRequest(path, { method, body: JSON.stringify(body) }).catch(() => null);
    const data = ((await r?.json().catch(() => ({}))) ?? {}) as { id?: string; status?: string; error?: string };
    setBusy(false);
    if (r?.ok) return data;
    setMessage(data.error ?? 'Veska could not be reached. Try again.');
    setSetup(/CRM, Calls/.test(data.error ?? ''));
    return null;
  };
  const start = async () => {
    const d = await send('/crm-calls', 'POST', { contactId, dealId });
    if (d) setCall({ id: d.id!, status: d.status!, error: null, endedAt: null, seconds: 0 });
  };
  const saveNote = async () => {
    if (await send(`/crm-calls/${call!.id}`, 'PATCH', { note })) { setNote(''); setMessage('Note saved on the timeline'); }
  };

  return (
    <div className="my-6 rounded-xl border border-gray-200 bg-white px-5 py-3 text-sm">
      <div className="flex flex-wrap items-center gap-3">
        <button type="button" disabled={busy || running} onClick={() => void start()} className="inline-flex items-center gap-1.5 rounded-md border border-gray-300 px-3 py-1.5 font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50"><Phone className="h-4 w-4" /> Call</button>
        <span role="status" className="text-gray-600">{call ? (call.error ?? TEXT[call.status] ?? call.status) : ''}</span>
        <Link href="/dashboard/crm/calls" className="ml-auto text-gray-500 hover:text-gray-900 hover:underline">{setup ? 'Set up calling' : 'All calls'}</Link>
      </div>
      {call?.endedAt && call.status !== 'canceled' && (
        <form className="mt-3 flex gap-2" onSubmit={(e) => { e.preventDefault(); void saveNote(); }}>
          <input aria-label="Note about the call" required value={note} onChange={(e) => setNote(e.target.value)} placeholder="What was agreed?" className="flex-1 rounded border border-gray-300 px-2 py-1.5" />
          <button disabled={busy} className="rounded-md border border-gray-300 px-3 py-1.5 text-gray-700 hover:bg-gray-50 disabled:opacity-50">Save note</button>
        </form>
      )}
      {message && <p role="alert" className="mt-2 text-gray-700">{message}</p>}
    </div>
  );
}
