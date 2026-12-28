'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { ArrowLeft, Smile, Sparkles, Trash2 } from 'lucide-react';
import { button, input, main, request } from '../campaigns/_shared';

type Kind = 'nps' | 'csat';
interface Form { name: string; kind: Kind; question: string; followUp: string; thanks: string; afterTicket: boolean; waitDays: number; active: boolean }
interface Survey extends Form { id: string; sent: number; answers: number; high: number; low: number; result: number | null }
interface Results { answers: Array<{ id: string; score: number; comment: string | null; email: string; contactId: string | null; name: string | null; answeredAt: string }>; months: Array<{ month: string; answers: number; result: number | null }> }
interface Summary { summary: string; themes: Array<{ theme: string; count: number; mood: string }>; advice: string[]; comments: number }

const QUESTION: Record<Kind, string> = { nps: 'How likely are you to recommend us to a friend or colleague?', csat: 'How happy are you with the help you received?' };
const BLANK: Form = { name: '', kind: 'nps', question: QUESTION.nps, followUp: 'What is the main reason for your score?', thanks: 'Thank you for your feedback.', afterTicket: false, waitDays: 90, active: true };
const show = (kind: Kind, n: number | null) => (n === null ? 'No answers' : kind === 'nps' ? (n > 0 ? `+${n}` : String(n)) : `${n}%`);
const label = (kind: Kind) => (kind === 'nps' ? 'Net Promoter Score' : 'Satisfied customers');
const tone = (kind: Kind, n: number) => ((kind === 'nps' ? n >= 9 : n >= 4) ? 'bg-green-50 text-green-700' : (kind === 'nps' ? n <= 6 : n <= 2) ? 'bg-red-50 text-red-700' : 'bg-gray-100 text-gray-700');

export function Surveys() {
  const [list, setList] = useState<Survey[] | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [edit, setEdit] = useState<(Form & { id?: string }) | null>(null);
  const [note, setNote] = useState('');
  const load = useCallback(async () => {
    const r = await request<{ surveys: Survey[] }>('/crm-surveys');
    setList(r.data?.surveys ?? []);
    setNote(r.error ?? '');
  }, []);
  useEffect(() => { void load(); }, [load]);
  const chosen = list?.find((s) => s.id === open);
  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center gap-3">
        <div className="min-w-0 flex-1">
          <h1 className="flex items-center gap-2 text-xl font-semibold text-gray-900"><Smile className="h-5 w-5 text-indigo-600" /> Surveys</h1>
          <p className="text-sm text-gray-500">Ask customers how happy they are, after a support ticket or in a campaign. A low score creates a follow-up task.</p>
        </div>
        {!edit && !chosen && <button type="button" className={main} onClick={() => setEdit(BLANK)}>New survey</button>}
      </div>
      {note && <p role="alert" className="text-sm text-red-600">{note}</p>}
      {edit ? <Editor start={edit} locked={Boolean(edit.id && list?.find((s) => s.id === edit.id)?.sent)} onDone={() => { setEdit(null); void load(); }} /> : chosen ? (
        <One s={chosen} onBack={() => { setOpen(null); void load(); }} onEdit={() => setEdit(chosen)} />
      ) : !list ? <p className="text-sm text-gray-500">Loading...</p> : !list.length ? <p className="rounded-xl border border-gray-200 bg-white px-5 py-10 text-center text-sm text-gray-500">No surveys yet.</p> : (
        <div className="grid gap-4 md:grid-cols-2">
          {list.map((s) => (
            <button key={s.id} type="button" onClick={() => setOpen(s.id)} className="rounded-xl border border-gray-200 bg-white p-5 text-left text-sm hover:border-gray-300">
              <span className="flex items-center gap-2"><span className="min-w-0 flex-1 truncate font-medium text-gray-900">{s.name}</span>{s.afterTicket && <span className="rounded bg-gray-100 px-1.5 py-0.5 text-xs text-gray-700">{s.active ? 'After each ticket' : 'Paused'}</span>}</span>
              <span className="mt-2 block text-2xl font-semibold text-gray-900">{show(s.kind, s.result)}</span>
              <span className="block text-gray-500">{label(s.kind)}, {s.answers} of {s.sent} answered</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function Editor({ start, locked, onDone }: { start: Form & { id?: string }; locked: boolean; onDone: () => void }) {
  const [f, setF] = useState(start);
  const [note, setNote] = useState('');
  const save = async () => {
    const { name, kind, question, followUp, thanks, afterTicket, waitDays, active } = f;
    const r = await request(`/crm-surveys${f.id ? `/${f.id}` : ''}`, f.id ? 'PUT' : 'POST', { name, kind, question, followUp, thanks, afterTicket, waitDays, active });
    if (r.error) setNote(r.error);
    else onDone();
  };
  const kind = (k: Kind) => setF({ ...f, kind: k, question: f.question === QUESTION[f.kind] ? QUESTION[k] : f.question });
  return (
    <form className="max-w-2xl space-y-4 rounded-xl border border-gray-200 bg-white p-5 text-sm" onSubmit={(e) => { e.preventDefault(); void save(); }}>
      <label className="block">Name (only you see it)<input required className={input} value={f.name} maxLength={100} onChange={(e) => setF({ ...f, name: e.target.value })} /></label>
      <fieldset disabled={locked} className="space-y-1"><legend>Scale</legend>
        <label className="flex items-center gap-2"><input type="radio" name="kind" checked={f.kind === 'nps'} onChange={() => kind('nps')} /> Would they recommend you, 0 to 10 (Net Promoter Score)</label>
        <label className="flex items-center gap-2"><input type="radio" name="kind" checked={f.kind === 'csat'} onChange={() => kind('csat')} /> How satisfied are they, 1 to 5</label>
        {locked && <p className="text-xs text-gray-500">The scale is fixed because the survey was already sent.</p>}
      </fieldset>
      <label className="block">Question<input required className={input} value={f.question} maxLength={300} onChange={(e) => setF({ ...f, question: e.target.value })} /></label>
      <label className="block">Question for the comment<input required className={input} value={f.followUp} maxLength={300} onChange={(e) => setF({ ...f, followUp: e.target.value })} /></label>
      <label className="block">Thank you text<input required className={input} value={f.thanks} maxLength={500} onChange={(e) => setF({ ...f, thanks: e.target.value })} /></label>
      <label className="flex items-center gap-2"><input type="checkbox" checked={f.afterTicket} onChange={(e) => setF({ ...f, afterTicket: e.target.checked })} /> Send it when a support ticket is solved</label>
      {f.afterTicket && <label className="flex items-center gap-2"><input type="checkbox" checked={f.active} onChange={(e) => setF({ ...f, active: e.target.checked })} /> Active</label>}
      <label className="block">Ask the same person again after how many days<input type="number" min={0} max={730} required className={input} value={f.waitDays} onChange={(e) => setF({ ...f, waitDays: Number(e.target.value) })} /></label>
      {note && <p role="alert" className="text-red-600">{note}</p>}
      <div className="flex gap-2"><button className={main}>Save survey</button><button type="button" className={button} onClick={onDone}>Cancel</button></div>
    </form>
  );
}

function One({ s, onBack, onEdit }: { s: Survey; onBack: () => void; onEdit: () => void }) {
  const [r, setR] = useState<Results | null>(null);
  const [sum, setSum] = useState<Summary | null>(null);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => { void request<Results>(`/crm-surveys/${s.id}/answers`).then((x) => { setR(x.data ?? null); setNote(x.error ?? ''); }); }, [s.id]);
  const summarize = async () => {
    setBusy(true);
    const x = await request<Summary>(`/crm-surveys/${s.id}/summary`, 'POST', {});
    setBusy(false);
    setSum(x.data ?? null);
    setNote(x.error ?? '');
  };
  const remove = async () => {
    if (!confirm(`Delete "${s.name}" and its ${s.answers} answers? This cannot be undone.`)) return;
    const x = await request(`/crm-surveys/${s.id}`, 'DELETE');
    if (x.error) setNote(x.error);
    else onBack();
  };
  const part = (n: number) => (s.answers ? Math.round((n / s.answers) * 100) : 0);
  return (
    <div className="space-y-4 text-sm">
      <div className="flex flex-wrap items-center gap-2"><button type="button" className={button} onClick={onBack}><ArrowLeft className="h-4 w-4" /> All surveys</button><span className="flex-1" /><button type="button" className={button} onClick={onEdit}>Edit</button><button type="button" aria-label="Delete survey" className={button} onClick={() => void remove()}><Trash2 className="h-4 w-4" /></button></div>
      {note && <p role="alert" className="text-red-600">{note}</p>}
      <section className="rounded-xl border border-gray-200 bg-white p-5">
        <p className="text-gray-500">{s.question}</p>
        <p className="mt-2 text-3xl font-semibold text-gray-900">{show(s.kind, s.result)}</p>
        <p className="text-gray-500">{label(s.kind)}, {s.answers} of {s.sent} answered</p>
        {s.answers > 0 && (
          <>
            <div className="mt-3 flex h-2 gap-0.5 overflow-hidden rounded-full" aria-hidden><span className="bg-green-600" style={{ width: `${part(s.high)}%` }} /><span className="flex-1 bg-gray-300" /><span className="bg-red-600" style={{ width: `${part(s.low)}%` }} /></div>
            <p className="mt-1 text-gray-700">{s.high} happy, {s.answers - s.high - s.low} neutral, {s.low} unhappy</p>
          </>
        )}
        {r && r.months.length > 1 && <p className="mt-3 text-gray-500">{r.months.slice(-6).map((m) => `${m.month}: ${show(s.kind, m.result)} (${m.answers})`).join(', ')}</p>}
      </section>
      <section className="rounded-xl border border-gray-200 bg-white p-5">
        <div className="flex items-center gap-2"><h2 className="flex-1 font-medium text-gray-900">What customers say</h2><button type="button" className={button} disabled={busy} onClick={() => void summarize()}><Sparkles className="h-4 w-4" /> {busy ? 'Reading...' : 'Summarise'}</button></div>
        {sum && (
          <div className="mt-3 space-y-2 rounded-lg bg-gray-50 p-4 text-gray-700"><p>{sum.summary}</p><ul className="list-disc pl-5">{sum.themes.map((t) => <li key={t.theme}>{t.theme}: about {t.count}, {t.mood}</li>)}</ul>{sum.advice.length > 0 && <p>Next steps: {sum.advice.join(' ')}</p>}<p className="text-xs text-gray-500">Written by AI from the last {sum.comments} comments.</p></div>
        )}
        {!r ? <p className="mt-3 text-gray-500">Loading...</p> : !r.answers.length ? <p className="mt-3 text-gray-500">No answers yet.{s.afterTicket ? '' : ' Add this survey to a campaign to send it.'}</p> : (
          <ul className="mt-2 divide-y divide-gray-100">
            {r.answers.map((a) => (
              <li key={a.id} className="flex gap-3 py-3"><span className={`h-fit min-w-8 rounded px-1.5 py-0.5 text-center font-medium ${tone(s.kind, a.score)}`}>{a.score}</span>
                <span className="min-w-0 flex-1"><span className="block text-gray-900">{a.contactId ? <Link className="hover:underline" href={`/dashboard/crm/contacts/${a.contactId}`}>{a.name ?? a.email}</Link> : a.email}</span>{a.comment && <span className="block whitespace-pre-wrap break-words text-gray-700">{a.comment}</span>}</span>
                <span className="text-gray-500">{new Date(a.answeredAt).toLocaleDateString()}</span></li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
