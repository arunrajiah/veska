'use client';

import { useCallback, useEffect, useState, useTransition } from 'react';
import { Sparkles, TrendingUp, AlertTriangle, Users, ListChecks, FileInput, Factory, Copy } from 'lucide-react';
import { apiRequest } from '@/lib/api-client';
import { QuotaCard } from './_quotas';

interface Bucket { period: string; pipeline: number; weighted: number; commit: number; bestCase: number; won: number; dealCount: number }
interface Forecast { buckets: Bucket[]; totals: Omit<Bucket, 'period'>; winRate: number | null; avgDealSize: number | null; avgSalesCycleDays: number | null }
interface Signal { label: string; points: number }
interface DealHealth { dealId: string; title: string; value: number; stageName?: string; contactName?: string; health: string; score: number; signals: Signal[]; nextBestAction: string }
interface DupContact { id: string; name: string; email?: string; phone?: string; company?: string }
interface DupGroup { ids: string[]; reasons: string[]; confidence: string; contacts: DupContact[] }
interface Task { id: string; subject?: string; dueAt?: string; contactName?: string; dealTitle?: string }
interface LostReason { reason: string; deals: number; value: number }
interface Preset { key: string; label: string; pipeline: string; stages: { name: string; probability: number }[] }
interface WebForm { id: string; name: string; publicKey: string; submissions: number; active: boolean }
interface ScoreSummary { scored: number; distribution: Record<string, number>; top: { id: string; name: string; score: number; grade: string }[] }

const money = (n: number | null | undefined) =>
  new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 }).format(Number(n ?? 0));

const HEALTH_BADGE: Record<string, string> = {
  healthy: 'bg-green-100 text-green-700',
  at_risk: 'bg-yellow-100 text-yellow-800',
  stalled: 'bg-red-100 text-red-700',
};

async function getJson<T>(path: string, fallback: T): Promise<T> {
  try {
    const r = await apiRequest(path, { cache: 'no-store' });
    return r.ok ? ((await r.json()) as T) : fallback;
  } catch {
    return fallback;
  }
}

function Card({ title, icon: Icon, children, action }: { title: string; icon: typeof Sparkles; children: React.ReactNode; action?: React.ReactNode }) {
  return (
    <section className="rounded-xl border border-gray-200 bg-white p-5">
      <div className="mb-4 flex items-center justify-between gap-2">
        <h2 className="flex items-center gap-2 text-sm font-semibold text-gray-900"><Icon className="h-4 w-4 text-indigo-600" />{title}</h2>
        {action}
      </div>
      {children}
    </section>
  );
}

export function CrmInsights() {
  const [forecast, setForecast] = useState<Forecast | null>(null);
  const [health, setHealth] = useState<DealHealth[]>([]);
  const [dups, setDups] = useState<DupGroup[]>([]);
  const [tasks, setTasks] = useState<Task[]>([]);
  const [lost, setLost] = useState<LostReason[]>([]);
  const [presets, setPresets] = useState<Preset[]>([]);
  const [forms, setForms] = useState<WebForm[]>([]);
  const [scores, setScores] = useState<ScoreSummary | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const [formName, setFormName] = useState('');
  const [preset, setPreset] = useState('');

  const load = useCallback(async () => {
    const [f, h, d, t, l, p, w] = await Promise.all([
      getJson<Forecast | null>('/crm-intel/forecast', null),
      getJson<DealHealth[]>('/crm-intel/deals/health', []),
      getJson<DupGroup[]>('/crm-intel/duplicates', []),
      getJson<Task[]>('/crm-intel/tasks?days=7', []),
      getJson<LostReason[]>('/crm-intel/lost-reasons', []),
      getJson<Preset[]>('/crm-intel/industry-presets', []),
      getJson<WebForm[]>('/crm-intel/forms', []),
    ]);
    setForecast(f); setHealth(h); setDups(d); setTasks(t); setLost(l); setPresets(p); setForms(w);
  }, []);

  useEffect(() => { void load(); }, [load]);

  const act = (fn: () => Promise<Response>, ok: string) =>
    start(async () => {
      const r = await fn();
      setMessage(r.ok ? ok : `Failed: ${await r.text()}`);
      if (r.ok) await load();
    });

  const scoreAll = () =>
    start(async () => {
      const r = await apiRequest('/crm-intel/contacts/score-all', { method: 'POST' });
      if (r.ok) { setScores(await r.json()); setMessage('Lead scores updated'); } else setMessage('Scoring failed');
    });

  const merge = (g: DupGroup) => {
    const [primary, ...rest] = g.ids;
    act(() => apiRequest('/crm-intel/contacts/merge', { method: 'POST', body: JSON.stringify({ primaryId: primary, duplicateIds: rest }) }), 'Contacts merged');
  };

  const apiBase = typeof window !== 'undefined' ? (process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:3001') : '';
  const atRisk = health.filter((d) => d.health !== 'healthy');
  const maxBucket = Math.max(1, ...(forecast?.buckets.map((b) => b.pipeline) ?? [1]));

  return (
    <div className="space-y-6">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-gray-900">Revenue intelligence</h1>
          <p className="text-sm text-gray-500">Forecast, deal risk, lead scores and data hygiene in one place. Ask the AI assistant about any of it.</p>
        </div>
        {message && <p role="status" className="rounded-md bg-indigo-50 px-3 py-1.5 text-sm text-indigo-700">{message}</p>}
      </header>

      <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
        {[
          ['Open pipeline', money(forecast?.totals.pipeline)],
          ['Weighted', money(forecast?.totals.weighted)],
          ['Commit', money(forecast?.totals.commit)],
          ['Win rate', forecast?.winRate != null ? `${Math.round(forecast.winRate * 100)}%` : 'n/a'],
          ['Avg cycle', forecast?.avgSalesCycleDays != null ? `${forecast.avgSalesCycleDays} days` : 'n/a'],
        ].map(([label, value]) => (
          <div key={label} className="rounded-xl border border-gray-200 bg-white p-4">
            <p className="text-xs text-gray-500">{label}</p>
            <p className="mt-1 text-xl font-semibold text-gray-900">{value}</p>
          </div>
        ))}
      </div>

      <Card title="Forecast by close month" icon={TrendingUp}>
        {!forecast?.buckets.length ? <p className="text-sm text-gray-500">No open deals yet.</p> : (
          <div className="space-y-2">
            {forecast.buckets.map((b) => (
              <div key={b.period} className="grid grid-cols-[80px_1fr_auto] items-center gap-3 text-sm">
                <span className="text-gray-600">{b.period === 'no_date' ? 'No date' : b.period}</span>
                <div className="relative h-5 rounded bg-gray-100" title={`Pipeline ${money(b.pipeline)}`}>
                  <div className="absolute inset-y-0 left-0 rounded bg-indigo-200" style={{ width: `${(b.pipeline / maxBucket) * 100}%` }} />
                  <div className="absolute inset-y-0 left-0 rounded bg-indigo-600" style={{ width: `${(b.weighted / maxBucket) * 100}%` }} />
                </div>
                <span className="tabular-nums text-gray-900">{money(b.weighted)} <span className="text-gray-400">/ {money(b.pipeline)}</span></span>
              </div>
            ))}
            <p className="pt-1 text-xs text-gray-500">Dark bar: probability-weighted. Light bar: total open pipeline.</p>
          </div>
        )}
      </Card>

      <QuotaCard />

      <div className="grid gap-6 lg:grid-cols-2">
        <Card title={`Deals needing attention (${atRisk.length})`} icon={AlertTriangle}>
          {!atRisk.length ? <p className="text-sm text-gray-500">All open deals look healthy.</p> : (
            <ul className="divide-y divide-gray-100">
              {atRisk.slice(0, 8).map((d) => (
                <li key={d.dealId} className="py-3">
                  <div className="flex items-center justify-between gap-2">
                    <a href={`/dashboard/crm/deals/${d.dealId}`} className="truncate text-sm font-medium text-gray-900 hover:underline">{d.title}</a>
                    <span className={`shrink-0 rounded-full px-2 py-0.5 text-xs ${HEALTH_BADGE[d.health] ?? ''}`}>{d.health.replace('_', ' ')} · {d.score}</span>
                  </div>
                  <p className="text-xs text-gray-500">{money(d.value)}{d.stageName ? ` · ${d.stageName}` : ''}{d.contactName ? ` · ${d.contactName}` : ''}</p>
                  <p className="mt-1 text-xs text-gray-600">{d.signals.filter((s) => s.points < 0).map((s) => s.label).join(' · ')}</p>
                  <p className="mt-1 text-xs font-medium text-indigo-700">Next: {d.nextBestAction}</p>
                </li>
              ))}
            </ul>
          )}
        </Card>

        <Card title="Tasks due this week" icon={ListChecks}>
          {!tasks.length ? <p className="text-sm text-gray-500">Nothing due.</p> : (
            <ul className="divide-y divide-gray-100">
              {tasks.slice(0, 10).map((t) => {
                const overdue = t.dueAt && new Date(t.dueAt).getTime() < Date.now();
                return (
                  <li key={t.id} className="flex items-center justify-between gap-2 py-2 text-sm">
                    <span className="truncate">{t.subject ?? 'Task'}<span className="text-gray-400"> · {t.dealTitle ?? t.contactName ?? ''}</span></span>
                    <span className="flex items-center gap-2">
                      <span className={`text-xs ${overdue ? 'text-red-600' : 'text-gray-500'}`}>{t.dueAt ? new Date(t.dueAt).toLocaleDateString() : 'No date'}</span>
                      <button disabled={pending} onClick={() => act(() => apiRequest(`/crm-intel/activities/${t.id}`, { method: 'PATCH', body: JSON.stringify({ complete: true }) }), 'Task completed')} className="rounded border border-gray-200 px-2 py-0.5 text-xs hover:bg-gray-50">Done</button>
                    </span>
                  </li>
                );
              })}
            </ul>
          )}
        </Card>

        <Card title="Lead scoring" icon={Sparkles} action={<button disabled={pending} onClick={scoreAll} className="rounded-md bg-indigo-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-indigo-700 disabled:opacity-50">Re-score all</button>}>
          {!scores ? <p className="text-sm text-gray-500">Scores blend fit (title, domain, source) and engagement (recent touchpoints, open deals). Run a re-score to refresh grades.</p> : (
            <>
              <div className="mb-3 flex gap-2 text-xs">
                {(['A', 'B', 'C', 'D'] as const).map((g) => <span key={g} className="rounded bg-gray-100 px-2 py-1">{g}: {scores.distribution[g] ?? 0}</span>)}
              </div>
              <ul className="space-y-1 text-sm">
                {scores.top.map((s) => <li key={s.id} className="flex justify-between"><span>{s.name}</span><span className="tabular-nums text-gray-600">{s.score} ({s.grade})</span></li>)}
              </ul>
            </>
          )}
        </Card>

        <Card title={`Possible duplicates (${dups.length})`} icon={Users}>
          {!dups.length ? <p className="text-sm text-gray-500">No duplicates found.</p> : (
            <ul className="divide-y divide-gray-100">
              {dups.slice(0, 6).map((g) => (
                <li key={g.ids.join()} className="flex items-start justify-between gap-3 py-2 text-sm">
                  <div className="min-w-0">
                    <p className="truncate">{g.contacts.map((c) => c?.name).join(', ')}</p>
                    <p className="text-xs text-gray-500">{g.reasons.join(', ')} · {g.confidence} confidence</p>
                  </div>
                  <button disabled={pending} onClick={() => merge(g)} className="shrink-0 rounded border border-gray-200 px-2 py-0.5 text-xs hover:bg-gray-50">Merge into first</button>
                </li>
              ))}
            </ul>
          )}
        </Card>

        <Card title="Why deals are lost" icon={AlertTriangle}>
          {!lost.length ? <p className="text-sm text-gray-500">No lost deals with reasons yet. Reasons are required when marking a deal lost.</p> : (
            <ul className="space-y-1 text-sm">
              {lost.map((l) => <li key={l.reason} className="flex justify-between"><span>{l.reason}</span><span className="tabular-nums text-gray-600">{l.deals} · {money(l.value)}</span></li>)}
            </ul>
          )}
        </Card>

        <Card title="Industry setup" icon={Factory}>
          <p className="mb-3 text-sm text-gray-500">Add a ready-made pipeline, stage probabilities and custom fields for your industry.</p>
          <div className="flex gap-2">
            <select aria-label="Industry" value={preset} onChange={(e) => setPreset(e.target.value)} className="min-w-0 flex-1 rounded-md border border-gray-300 px-2 py-1.5 text-sm">
              <option value="">Choose an industry</option>
              {presets.map((p) => <option key={p.key} value={p.key}>{p.label}</option>)}
            </select>
            <button disabled={!preset || pending} onClick={() => act(() => apiRequest(`/crm-intel/industry-presets/${preset}/apply`, { method: 'POST' }), 'Industry pipeline added')} className="rounded-md bg-indigo-600 px-3 py-1.5 text-xs font-medium text-white disabled:opacity-50">Apply</button>
          </div>
          {preset && <p className="mt-2 text-xs text-gray-500">{presets.find((p) => p.key === preset)?.stages.map((s) => `${s.name} (${s.probability}%)`).join(' → ')}</p>}
        </Card>
      </div>

      <Card title="Web-to-lead forms" icon={FileInput}>
        <form className="mb-4 flex gap-2" onSubmit={(e) => { e.preventDefault(); if (formName) act(() => apiRequest('/crm-intel/forms', { method: 'POST', body: JSON.stringify({ name: formName, createDeal: true }) }), 'Form created'); setFormName(''); }}>
          <input value={formName} onChange={(e) => setFormName(e.target.value)} placeholder="Form name, e.g. Website contact" className="min-w-0 flex-1 rounded-md border border-gray-300 px-2 py-1.5 text-sm" />
          <button disabled={!formName || pending} className="rounded-md bg-indigo-600 px-3 py-1.5 text-xs font-medium text-white disabled:opacity-50">Create form</button>
        </form>
        {!forms.length ? <p className="text-sm text-gray-500">Embed a form on your website to capture leads straight into the CRM, with round-robin owner assignment.</p> : (
          <ul className="divide-y divide-gray-100">
            {forms.map((f) => {
              const snippet = `<iframe src="/api/veska/forms/${f.publicKey}" style="border:0;width:100%;height:480px"></iframe>`;
              return (
                <li key={f.id} className="flex items-center justify-between gap-3 py-2 text-sm">
                  <span>{f.name} <span className="text-gray-400">· {f.submissions} submissions{f.active ? '' : ' · paused'}</span></span>
                  <button onClick={() => { void navigator.clipboard?.writeText(snippet); setMessage('Embed code copied'); }} className="flex items-center gap-1 rounded border border-gray-200 px-2 py-0.5 text-xs hover:bg-gray-50"><Copy className="h-3 w-3" />Copy embed</button>
                </li>
              );
            })}
          </ul>
        )}
      </Card>
    </div>
  );
}
