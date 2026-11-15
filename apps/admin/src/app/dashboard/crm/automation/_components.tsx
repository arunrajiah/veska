'use client';

import { useCallback, useEffect, useState, useTransition } from 'react';
import { Workflow, Plus, Trash2, Send, MapPin, Newspaper } from 'lucide-react';
import { apiRequest } from '@/lib/api-client';

interface Condition { field: string; op: string; value?: string | number | string[] }
interface Rule { id: string; name: string; priority: number; active: boolean; conditions: Condition[]; ownerIds: string[]; matches: number }
interface Digest { text: string; atRisk: unknown[]; overdueTasks: number; dueToday: number; hotLeads: unknown[] }

const FIELD_LABEL: Record<string, string> = {
  country: 'Country', region: 'Region', city: 'City', industry: 'Industry', employee_count: 'Employees', source: 'Lead source',
  title: 'Job title', email_domain: 'Email domain', company: 'Company', tags: 'Tag', lifecycle_stage: 'Lifecycle stage',
};
const OP_LABEL: Record<string, string> = {
  equals: 'is', not_equals: 'is not', in: 'is any of', contains: 'contains', ends_with: 'ends with', gte: 'at least', lte: 'at most', is_set: 'is set',
};

async function getJson<T>(path: string, fallback: T): Promise<T> {
  try {
    const r = await apiRequest(path, { cache: 'no-store' });
    return r.ok ? ((await r.json()) as T) : fallback;
  } catch {
    return fallback;
  }
}

const describe = (c: Condition) =>
  `${FIELD_LABEL[c.field] ?? c.field} ${OP_LABEL[c.op] ?? c.op}${c.op === 'is_set' ? '' : ` ${Array.isArray(c.value) ? c.value.join(', ') : String(c.value)}`}`;

export function Automation() {
  const [rules, setRules] = useState<Rule[]>([]);
  const [schema, setSchema] = useState<{ fields: string[]; ops: string[] }>({ fields: [], ops: [] });
  const [digest, setDigest] = useState<Digest | null>(null);
  const [name, setName] = useState('');
  const [priority, setPriority] = useState(100);
  const [owners, setOwners] = useState('');
  const [conds, setConds] = useState<Array<{ field: string; op: string; value: string }>>([]);
  const [message, setMessage] = useState<string | null>(null);
  const [pending, start] = useTransition();

  const load = useCallback(async () => {
    const [r, s, d] = await Promise.all([
      getJson<Rule[]>('/crm-ai/assignment-rules', []),
      getJson('/crm-ai/assignment-rules/schema', { fields: [], ops: [] }),
      getJson<Digest | null>('/crm-ai/digest', null),
    ]);
    setRules(r); setSchema(s); setDigest(d);
  }, []);
  useEffect(() => { void load(); }, [load]);

  const call = (fn: () => Promise<Response>, ok: (r: Response) => Promise<string> | string) =>
    start(async () => {
      const r = await fn();
      if (!r.ok) { setMessage(((await r.json().catch(() => ({}))) as { error?: string }).error ?? `Request failed (${r.status})`); return; }
      setMessage(await ok(r));
      await load();
    });

  const create = () => {
    const conditions = conds.map((c) => ({
      field: c.field,
      op: c.op,
      value: c.op === 'is_set' ? undefined : c.op === 'gte' || c.op === 'lte' ? Number(c.value) : c.op === 'in' || c.op === 'contains' || c.op === 'ends_with' ? c.value.split(',').map((v) => v.trim()).filter(Boolean) : c.value,
    }));
    call(() => apiRequest('/crm-ai/assignment-rules', {
      method: 'POST',
      body: JSON.stringify({ name, priority, conditions, ownerIds: owners.split(',').map((o) => o.trim()).filter(Boolean) }),
    }), () => { setName(''); setOwners(''); setConds([]); return 'Rule created'; });
  };

  return (
    <div className="space-y-6">
      <header>
        <h1 className="flex items-center gap-2 text-2xl font-bold text-gray-900"><Workflow className="h-6 w-6 text-indigo-600" />Automation</h1>
        <p className="text-sm text-gray-500">Route new leads to the right owner automatically, and get a daily pipeline digest in Slack, email or a webhook.</p>
      </header>
      {message && <p role="status" className="rounded-md bg-indigo-50 px-3 py-2 text-sm text-indigo-700">{message}</p>}

      <section className="rounded-xl border border-gray-200 bg-white p-5">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h2 className="flex items-center gap-2 text-sm font-semibold text-gray-900"><MapPin className="h-4 w-4 text-indigo-600" />Assignment rules and territories</h2>
          <button disabled={pending} onClick={() => call(() => apiRequest('/crm-ai/assignment-rules/apply', { method: 'POST', body: '{}' }), async (r) => { const b = (await r.json()) as { assigned: number; unmatched: number }; return `Assigned ${b.assigned} unassigned contact(s); ${b.unmatched} matched no rule`; })} className="rounded-md border border-gray-200 px-3 py-1.5 text-xs hover:bg-gray-50">Assign unassigned contacts now</button>
        </div>
        <p className="mb-4 text-xs text-gray-500">New contacts without an owner go to the first matching rule (lowest priority number first), rotating through its owners. A rule with no conditions catches everyone else.</p>
        {!rules.length ? <p className="text-sm text-gray-500">No rules yet.</p> : (
          <ul className="mb-4 divide-y divide-gray-100">
            {rules.map((r) => (
              <li key={r.id} className="flex items-start justify-between gap-3 py-2 text-sm">
                <div className="min-w-0">
                  <p className="font-medium text-gray-900">{r.priority}. {r.name}{!r.active && <span className="ml-2 text-xs text-gray-400">off</span>}</p>
                  <p className="text-xs text-gray-500">{r.conditions.length ? r.conditions.map(describe).join(' and ') : 'Everyone'} → {r.ownerIds.join(', ')} · {r.matches} matched</p>
                </div>
                <span className="flex shrink-0 gap-1">
                  <button onClick={() => call(() => apiRequest(`/crm-ai/assignment-rules/${r.id}`, { method: 'PATCH', body: JSON.stringify({ active: !r.active }) }), () => (r.active ? 'Rule turned off' : 'Rule turned on'))} className="rounded border border-gray-200 px-2 text-xs">{r.active ? 'Turn off' : 'Turn on'}</button>
                  <button aria-label={`Delete ${r.name}`} onClick={() => call(() => apiRequest(`/crm-ai/assignment-rules/${r.id}`, { method: 'DELETE' }), () => 'Rule deleted')} className="rounded p-1 text-red-600 hover:bg-red-50"><Trash2 className="h-4 w-4" /></button>
                </span>
              </li>
            ))}
          </ul>
        )}
        <div className="space-y-2 border-t border-gray-100 pt-4 text-sm">
          <div className="flex flex-wrap gap-2">
            <input aria-label="Rule name" value={name} onChange={(e) => setName(e.target.value)} placeholder="Rule name, e.g. UK enterprise" className="min-w-0 flex-1 rounded border border-gray-300 px-2 py-1.5" />
            <label className="flex items-center gap-1 text-gray-600">Priority <input type="number" value={priority} onChange={(e) => setPriority(Number(e.target.value))} className="w-20 rounded border border-gray-300 px-2 py-1.5" /></label>
          </div>
          {conds.map((c, i) => (
            <div key={i} className="flex flex-wrap gap-2">
              <select aria-label="Field" value={c.field} onChange={(e) => setConds(conds.map((x, j) => (j === i ? { ...x, field: e.target.value } : x)))} className="rounded border border-gray-300 px-2 py-1">
                {schema.fields.map((f) => <option key={f} value={f}>{FIELD_LABEL[f] ?? f}</option>)}
              </select>
              <select aria-label="Operator" value={c.op} onChange={(e) => setConds(conds.map((x, j) => (j === i ? { ...x, op: e.target.value } : x)))} className="rounded border border-gray-300 px-2 py-1">
                {schema.ops.map((o) => <option key={o} value={o}>{OP_LABEL[o] ?? o}</option>)}
              </select>
              {c.op !== 'is_set' && <input aria-label="Value" value={c.value} onChange={(e) => setConds(conds.map((x, j) => (j === i ? { ...x, value: e.target.value } : x)))} placeholder={c.op === 'in' ? 'comma separated, e.g. UK, United Kingdom' : 'value'} className="min-w-0 flex-1 rounded border border-gray-300 px-2 py-1" />}
              <button aria-label="Remove condition" onClick={() => setConds(conds.filter((_, j) => j !== i))} className="rounded p-1 text-gray-400 hover:text-red-600"><Trash2 className="h-4 w-4" /></button>
            </div>
          ))}
          <button onClick={() => setConds([...conds, { field: 'country', op: 'in', value: '' }])} className="flex items-center gap-1 text-xs font-medium text-indigo-600"><Plus className="h-3.5 w-3.5" />Add condition</button>
          <div className="flex flex-wrap gap-2">
            <input aria-label="Owner ids" value={owners} onChange={(e) => setOwners(e.target.value)} placeholder="Owner user ids, comma separated (round robin)" className="min-w-0 flex-1 rounded border border-gray-300 px-2 py-1.5" />
            <button disabled={pending || !name.trim() || !owners.trim()} onClick={create} className="rounded-md bg-indigo-600 px-3 py-1.5 text-xs font-medium text-white disabled:opacity-50">Add rule</button>
          </div>
        </div>
      </section>

      <section className="rounded-xl border border-gray-200 bg-white p-5">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h2 className="flex items-center gap-2 text-sm font-semibold text-gray-900"><Newspaper className="h-4 w-4 text-indigo-600" />Daily pipeline digest</h2>
          <button disabled={pending} onClick={() => call(() => apiRequest('/crm-ai/digest/send', { method: 'POST' }), async (r) => { const b = (await r.json()) as { delivered: Array<{ ok: boolean }> }; return b.delivered.length ? `Sent to ${b.delivered.filter((d) => d.ok).length} of ${b.delivered.length} channel(s)` : 'Saved as an in-app notification. Route "crm.daily_digest" to a channel to receive it in Slack or email.'; })} className="flex items-center gap-1 rounded-md bg-indigo-600 px-3 py-1.5 text-xs font-medium text-white disabled:opacity-50"><Send className="h-3.5 w-3.5" />Send now</button>
        </div>
        <p className="mb-3 text-xs text-gray-500">Sent every day at 03:00 UTC to channels routed for <code>crm.daily_digest</code> in Settings, Notifications. Route <code>crm.hot_lead</code> to be alerted when a lead reaches grade A.</p>
        <pre className="whitespace-pre-wrap rounded-lg bg-gray-50 p-3 text-sm text-gray-800">{digest?.text ?? 'Loading...'}</pre>
      </section>
    </div>
  );
}
