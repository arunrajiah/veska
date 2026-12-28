'use client';

import { useCallback, useEffect, useState } from 'react';
import { Copy, Puzzle } from 'lucide-react';
import { LocalTime } from '@/components/local-time.js';
import { apiRequest } from '@/lib/api-client.js';

interface Field { key: string; label: string; type: 'text' | 'secret' | 'select'; required: boolean; help?: string; options?: Array<{ value: string; label: string }> }
interface Plugin {
  id: string; name: string; version: string; description: string; official: boolean; fields: Field[]; usesSignIn: boolean; installed: boolean;
  enabled?: boolean; config?: Record<string, string>; secretsSet?: string[]; missing?: string[]; connected?: boolean; ready?: boolean;
  webhookUrl?: string | null; webhookEvents?: string[];
}
export interface PluginList { plugins: Plugin[]; redirectUri: string }
interface Run { id: string; trigger: string; status: string; attempts: number; error: string | null; result: Record<string, unknown> | null; createdAt: string; nextTry: string | null }

const primary = 'text-sm px-4 py-2 rounded-lg bg-gray-900 text-white hover:bg-gray-700 disabled:opacity-50';
const secondary = 'text-sm px-4 py-2 rounded-lg border border-gray-200 text-gray-700 hover:bg-gray-50 disabled:opacity-50';
const field = 'mt-1 w-full px-3 py-2 text-sm bg-white border border-gray-200 rounded-lg text-gray-900 focus:outline-none focus:ring-1 focus:ring-gray-400';

async function call<T>(path: string, method: string, body?: unknown): Promise<{ data?: T; error?: string }> {
  const res = await apiRequest(path, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const data = (await res.json().catch(() => ({}))) as T & { error?: unknown };
  if (res.ok) return { data };
  return { error: res.status === 403 && !data.error ? 'You are not allowed to change plugins' : typeof data.error === 'string' ? data.error : 'That did not work' };
}

function statusOf(p: Plugin): [string, string] {
  if (!p.installed) return ['', ''];
  if (!p.enabled) return ['Paused', 'bg-gray-100 text-gray-600'];
  if (p.ready) return ['Working', 'bg-green-100 text-green-700'];
  return [p.missing?.length ? 'Needs settings' : 'Not connected', 'bg-amber-100 text-amber-800'];
}

function CopyLine({ label, value }: { label: string; value: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div>
      <p className="text-xs text-gray-500 mb-1">{label}</p>
      <div className="flex items-center gap-2">
        <code className="flex-1 min-w-0 truncate text-xs bg-gray-50 border border-gray-200 rounded-lg px-3 py-2 text-gray-700">{value}</code>
        <button type="button" className={`${secondary} inline-flex items-center gap-1.5`} onClick={() => void navigator.clipboard.writeText(value).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); })}>
          <Copy size={13} /> {copied ? 'Copied' : 'Copy'}
        </button>
      </div>
    </div>
  );
}

export function PluginsClient({ initial, failed }: { initial: PluginList; failed: boolean }) {
  const [plugins, setPlugins] = useState(initial.plugins);
  const [open, setOpen] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');
  const put = (p: Plugin) => setPlugins((prev) => prev.map((x) => (x.id === p.id ? p : x)));

  useEffect(() => {
    // Back from signing in with the other service.
    const wanted = new URLSearchParams(window.location.search).get('open');
    if (wanted) setOpen(wanted);
  }, []);

  const install = async (p: Plugin) => {
    setBusy(p.id);
    const r = await call<{ plugin: Plugin }>(`plugins/${p.id}/install`, 'POST');
    setBusy('');
    setError(r.error ?? '');
    if (r.data) { put(r.data.plugin); setOpen(p.id); }
  };

  return (
    <div className="px-4 sm:px-8 py-8 max-w-4xl">
      <h1 className="text-2xl font-semibold text-gray-900">Plugins</h1>
      <p className="text-sm text-gray-500 mt-1 mb-6">Keep Veska in step with the other tools you use.</p>
      {(failed || error) && <p role="alert" className="mb-4 text-sm px-4 py-2 rounded-lg bg-red-50 text-red-700">{error || 'The plugins could not be loaded.'}</p>}
      <div className="space-y-3">
        {plugins.map((p) => {
          const [status, tone] = statusOf(p);
          return (
            <div key={p.id} className="bg-white border border-gray-200 rounded-xl">
              <div className="p-5 flex items-start gap-4">
                <div className="w-9 h-9 rounded-lg bg-gray-100 flex items-center justify-center shrink-0"><Puzzle size={16} className="text-gray-600" /></div>
                <div className="flex-1 min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="font-medium text-gray-900">{p.name}</h2>
                    {status && <span className={`text-xs px-2 py-0.5 rounded-full font-medium ${tone}`}>{status}</span>}
                  </div>
                  <p className="text-sm text-gray-500 mt-0.5">{p.description}</p>
                </div>
                {p.installed
                  ? <button type="button" className={secondary} aria-expanded={open === p.id} onClick={() => setOpen(open === p.id ? null : p.id)}>{open === p.id ? 'Close' : 'Settings'}</button>
                  : <button type="button" className={primary} disabled={busy === p.id} onClick={() => void install(p)}>{busy === p.id ? 'Adding…' : 'Add'}</button>}
              </div>
              {p.installed && open === p.id && (
                <Settings plugin={p} redirectUri={initial.redirectUri} onChange={put} onRemoved={() => { put({ ...p, installed: false }); setOpen(null); }} />
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

function Settings({ plugin: p, redirectUri, onChange, onRemoved }: { plugin: Plugin; redirectUri: string; onChange: (p: Plugin) => void; onRemoved: () => void }) {
  const [values, setValues] = useState<Record<string, string>>({});
  const [message, setMessage] = useState<{ text: string; bad: boolean } | null>(null);
  const [busy, setBusy] = useState(false);

  const act = async (path: string, method: string, body: unknown, done: string) => {
    setBusy(true);
    const r = await call<{ plugin?: Plugin }>(`plugins/${p.id}${path}`, method, body);
    setBusy(false);
    setMessage(r.error ? { text: r.error, bad: true } : { text: done, bad: false });
    if (r.data?.plugin) { onChange(r.data.plugin); setValues({}); }
    return !r.error;
  };
  const connect = async () => {
    if (Object.keys(values).length && !(await act('', 'PUT', { values }, 'Saved'))) return;
    setBusy(true);
    const r = await call<{ url: string }>(`plugins/${p.id}/connect`, 'POST');
    setBusy(false);
    if (r.data) window.location.href = r.data.url;
    else setMessage({ text: r.error ?? 'That did not work', bad: true });
  };

  return (
    <div className="border-t border-gray-100 p-5 space-y-5">
      {p.usesSignIn && (
        <div className="space-y-3">
          <p className="text-sm text-gray-600">Create an app in the developer pages of {p.name}, enter this address as its redirect address, then fill in the client ID and secret it gives you.</p>
          <CopyLine label="Redirect address" value={redirectUri} />
        </div>
      )}
      {p.webhookUrl && <CopyLine label={`Webhook address for ${p.name} (${p.webhookEvents?.join(', ')})`} value={p.webhookUrl} />}
      {p.webhookUrl?.includes('://localhost') && <p className="text-xs text-amber-700">{p.name} cannot reach localhost. Set API_PUBLIC_URL to the public address of your API.</p>}

      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); void act('', 'PUT', { values }, 'Saved'); }}>
        <div className="grid sm:grid-cols-2 gap-4">
          {p.fields.map((f) => {
            const isSet = p.secretsSet?.includes(f.key);
            const value = values[f.key] ?? (f.type === 'secret' ? '' : (p.config?.[f.key] ?? ''));
            const change = (v: string) => setValues((prev) => {
              const next = { ...prev, [f.key]: v };
              // An untouched secret is left out, so saving does not clear it.
              if (f.type === 'secret' && !v) delete next[f.key];
              return next;
            });
            return (
              <label key={f.key} className="block text-xs font-medium text-gray-700">
                {f.label}{f.required ? '' : ' (optional)'}
                {f.type === 'select'
                  ? <select className={field} value={value} onChange={(e) => change(e.target.value)}>{f.options?.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}</select>
                  : <input className={field} type={f.type === 'secret' ? 'password' : 'text'} autoComplete="off" value={value} placeholder={isSet ? 'Saved. Type to replace it.' : ''} onChange={(e) => change(e.target.value)} />}
                {f.help && <span className="block mt-1 font-normal text-gray-500">{f.help}</span>}
              </label>
            );
          })}
        </div>
        {message && <p role="status" className={`text-sm ${message.bad ? 'text-red-600' : 'text-green-700'}`}>{message.text}</p>}
        <div className="flex flex-wrap gap-2">
          <button type="submit" className={p.usesSignIn && !p.connected ? secondary : primary} disabled={busy || !Object.keys(values).length}>Save</button>
          {p.usesSignIn && !p.connected && <button type="button" className={primary} disabled={busy} onClick={() => void connect()}>Sign in with {p.name}</button>}
          {p.usesSignIn && p.connected && <button type="button" className={secondary} disabled={busy} onClick={() => void act('/disconnect', 'POST', undefined, 'Disconnected')}>Disconnect</button>}
          <button type="button" className={secondary} disabled={busy} onClick={() => void act('', 'PUT', { enabled: !p.enabled }, p.enabled ? 'Paused' : 'Working again')}>{p.enabled ? 'Pause' : 'Resume'}</button>
          <button type="button" className="text-sm px-4 py-2 rounded-lg text-red-600 hover:bg-red-50 ml-auto" disabled={busy}
            onClick={() => { if (window.confirm(`Remove ${p.name}? Its settings and history are deleted. Records it created stay.`)) void act('', 'DELETE', undefined, 'Removed').then((ok) => { if (ok) onRemoved(); }); }}>
            Remove
          </button>
        </div>
      </form>
      <Runs pluginId={p.id} />
    </div>
  );
}

const RUN_TONE: Record<string, string> = { completed: 'bg-green-100 text-green-700', failed: 'bg-red-100 text-red-700', pending: 'bg-amber-100 text-amber-800', running: 'bg-blue-100 text-blue-700' };

function Runs({ pluginId }: { pluginId: string }) {
  const [runs, setRuns] = useState<Run[] | null>(null);
  const load = useCallback(() => call<{ runs: Run[] }>(`plugins/${pluginId}/runs`, 'GET').then((r) => setRuns(r.data?.runs ?? [])), [pluginId]);
  useEffect(() => {
    void load();
    const timer = setInterval(() => void load(), 10_000);
    return () => clearInterval(timer);
  }, [load]);

  return (
    <div>
      <h3 className="text-xs font-semibold text-gray-500 mb-2">Recent activity</h3>
      {!runs ? <p className="text-sm text-gray-400">Loading…</p> : !runs.length ? <p className="text-sm text-gray-500">Nothing yet. Activity shows up here once something changes.</p> : (
        <ul className="divide-y divide-gray-100 border border-gray-200 rounded-lg max-h-80 overflow-y-auto">
          {runs.map((r) => (
            <li key={r.id} className="px-4 py-2.5 text-sm flex flex-wrap items-center gap-x-3 gap-y-1">
              <span className={`text-xs px-2 py-0.5 rounded-full font-medium ${RUN_TONE[r.status] ?? 'bg-gray-100 text-gray-600'}`}>{r.status === 'pending' ? 'waiting' : r.status}</span>
              <span className="text-gray-900">{r.trigger}</span>
              <span className="text-xs text-gray-500"><LocalTime value={r.createdAt} /></span>
              {(r.status === 'failed' || r.nextTry) && (
                <button type="button" className="text-xs underline text-gray-600 hover:text-gray-900 ml-auto" onClick={() => void call(`plugins/runs/${r.id}/retry`, 'POST').then(load)}>Try again now</button>
              )}
              {r.error && <span className="basis-full text-xs text-red-600 break-words">{r.error}{r.nextTry && <> Next try: <LocalTime value={r.nextTry} /></>}</span>}
              {typeof (r.result?.['note'] ?? r.result?.['skipped']) === 'string' && <span className="basis-full text-xs text-gray-500">{String(r.result?.['note'] ?? r.result?.['skipped'])}</span>}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
