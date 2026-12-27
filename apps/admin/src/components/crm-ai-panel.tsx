'use client';

import { useState, useTransition } from 'react';
import { Send, Sparkles, Mail, FileText, NotebookPen, Copy } from 'lucide-react';
import { apiRequest } from '@/lib/api-client';

interface Props {
  contactId?: string;
  dealId?: string;
}

type Mode = 'idle' | 'draft' | 'summary' | 'notes';

/**
 * AI assistant for a contact or deal: draft a follow-up, summarise the
 * relationship, or turn pasted meeting notes into a summary and tasks.
 * A draft is only sent when a person clicks Send.
 */
export function CrmAiPanel({ contactId, dealId }: Props) {
  const [mode, setMode] = useState<Mode>('idle');
  const [goal, setGoal] = useState('');
  const [notes, setNotes] = useState('');
  const [draft, setDraft] = useState<{ subject: string; body: string; to?: string | null } | null>(null);
  const [summary, setSummary] = useState<{ summary: string; nextSteps: string[]; risks: string[] } | null>(null);
  const [notesResult, setNotesResult] = useState<{ summary: string; decisions: string[]; tasksCreated: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const ids = { contactId, dealId };

  const run = <T,>(path: string, payload: object, done: (r: T) => void) =>
    start(async () => {
      setError(null);
      setSent(null);
      const r = await apiRequest(path, { method: 'POST', body: JSON.stringify({ ...ids, ...payload }) });
      const body = (await r.json().catch(() => ({}))) as T & { error?: string };
      if (!r.ok) setError(body.error ?? `Request failed (${r.status})`);
      else done(body);
    });

  const tab = (m: Mode, label: string, Icon: typeof Mail) => (
    <button type="button" onClick={() => setMode(m)} aria-pressed={mode === m}
      className={`flex items-center gap-1 rounded-md px-2.5 py-1.5 text-xs font-medium ${mode === m ? 'bg-indigo-600 text-white' : 'bg-gray-100 text-gray-700 hover:bg-gray-200'}`}>
      <Icon className="h-3.5 w-3.5" />{label}
    </button>
  );

  return (
    <section className="mt-6 rounded-xl border border-indigo-100 bg-white p-5">
      <h2 className="mb-3 flex items-center gap-2 text-sm font-semibold text-gray-900"><Sparkles className="h-4 w-4 text-indigo-600" />AI assistant</h2>
      <div className="flex flex-wrap gap-2">
        {tab('draft', 'Draft follow-up', Mail)}
        {tab('summary', 'Summarise', FileText)}
        {tab('notes', 'Meeting notes', NotebookPen)}
      </div>
      {sent && <p role="status" className="mt-3 rounded-md bg-green-50 px-3 py-2 text-sm text-green-800">{sent}</p>}
      {error && <p role="alert" className="mt-3 rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}

      {mode === 'draft' && (
        <div className="mt-4 space-y-3 text-sm">
          <div className="flex gap-2">
            <input aria-label="Goal of the email" value={goal} onChange={(e) => setGoal(e.target.value)} placeholder="Goal, e.g. book a demo next week" className="min-w-0 flex-1 rounded border border-gray-300 px-2 py-1.5" />
            <button disabled={pending} onClick={() => run<typeof draft>('/crm-ai/draft-email', { goal }, setDraft)} className="rounded-md bg-indigo-600 px-3 py-1.5 text-xs font-medium text-white disabled:opacity-50">{pending ? 'Writing...' : 'Draft'}</button>
          </div>
          {draft && (
            <div className="space-y-2 rounded-lg bg-gray-50 p-3">
              <input aria-label="Draft subject" value={draft.subject} onChange={(e) => setDraft({ ...draft, subject: e.target.value })} className="w-full rounded border border-gray-200 px-2 py-1 font-medium" />
              <textarea aria-label="Draft body" value={draft.body} onChange={(e) => setDraft({ ...draft, body: e.target.value })} rows={8} className="w-full rounded border border-gray-200 px-2 py-1" />
              <div className="flex flex-wrap gap-2">
                <button onClick={() => navigator.clipboard?.writeText(`${draft.subject}\n\n${draft.body}`)} className="flex items-center gap-1 rounded border border-gray-200 bg-white px-2 py-1 text-xs"><Copy className="h-3 w-3" />Copy</button>
                {draft.to && <button disabled={pending || !draft.subject.trim() || !draft.body.trim()} onClick={() => run<{ from: string }>('/crm-mailbox/send', { subject: draft.subject, body: draft.body }, (r) => { setSent(`Sent to ${draft.to} from ${r.from}`); setDraft(null); })} className="flex items-center gap-1 rounded bg-indigo-600 px-2 py-1 text-xs font-medium text-white disabled:opacity-50"><Send className="h-3 w-3" />Send to {draft.to}</button>}
                {draft.to && <a href={`mailto:${encodeURIComponent(draft.to)}?subject=${encodeURIComponent(draft.subject)}&body=${encodeURIComponent(draft.body)}`} className="flex items-center gap-1 rounded border border-gray-200 bg-white px-2 py-1 text-xs"><Mail className="h-3 w-3" />Open in email</a>}
              </div>
              <p className="text-xs text-gray-500">Review before sending. Drafts use only what is in the CRM.</p>
            </div>
          )}
        </div>
      )}

      {mode === 'summary' && (
        <div className="mt-4 space-y-3 text-sm">
          <div className="flex gap-2">
            <button disabled={pending} onClick={() => run<typeof summary>('/crm-ai/summarize', {}, setSummary)} className="rounded-md bg-indigo-600 px-3 py-1.5 text-xs font-medium text-white disabled:opacity-50">{pending ? 'Reading...' : 'Summarise'}</button>
            {summary && <button disabled={pending} onClick={() => run<typeof summary>('/crm-ai/summarize', { save: true }, setSummary)} className="rounded-md border border-gray-200 px-3 py-1.5 text-xs">Save as note</button>}
          </div>
          {summary && (
            <div className="rounded-lg bg-gray-50 p-3">
              <p>{summary.summary}</p>
              {summary.nextSteps.length > 0 && <><p className="mt-2 text-xs font-semibold text-gray-700">Next steps</p><ul className="list-disc pl-5">{summary.nextSteps.map((s) => <li key={s}>{s}</li>)}</ul></>}
              {summary.risks.length > 0 && <><p className="mt-2 text-xs font-semibold text-gray-700">Risks</p><ul className="list-disc pl-5">{summary.risks.map((s) => <li key={s}>{s}</li>)}</ul></>}
            </div>
          )}
        </div>
      )}

      {mode === 'notes' && (
        <div className="mt-4 space-y-3 text-sm">
          <textarea aria-label="Meeting notes or transcript" value={notes} onChange={(e) => setNotes(e.target.value)} rows={6} placeholder="Paste meeting notes or a call transcript" className="w-full rounded border border-gray-300 px-2 py-1.5" />
          <button disabled={pending || notes.trim().length < 20} onClick={() => run<typeof notesResult>('/crm-ai/meeting-notes', { notes }, (r) => { setNotesResult(r); setNotes(''); })} className="rounded-md bg-indigo-600 px-3 py-1.5 text-xs font-medium text-white disabled:opacity-50">{pending ? 'Processing...' : 'Save summary and create tasks'}</button>
          {notesResult && (
            <div className="rounded-lg bg-green-50 p-3 text-green-900">
              <p>{notesResult.summary}</p>
              <p className="mt-2 text-xs">Saved to the timeline with {notesResult.tasksCreated} follow-up task(s).</p>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
