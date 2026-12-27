'use client';

import { useCallback, useEffect, useState, useTransition } from 'react';
import { Target } from 'lucide-react';
import { apiRequest } from '@/lib/api-client';

interface Row { ownerId: string; name: string; currency: string; target: number | null; won: number; commit: number; bestCase: number; attainment: number | null; projected: number; gap: number | null; excluded: number }
interface User { id: string; name: string }

const fmt = (n: number, currency: string) => new Intl.NumberFormat('en-US', { style: 'currency', currency, maximumFractionDigits: 0 }).format(n);

function periods(): string[] {
  const now = new Date();
  const out: string[] = [];
  for (let i = -1; i <= 2; i++) out.push(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + i, 1)).toISOString().slice(0, 7));
  const q = Math.floor(now.getUTCMonth() / 3);
  for (let i = 0; i <= 1; i++) out.push(`${now.getUTCFullYear() + Math.floor((q + i) / 4)}-Q${((q + i) % 4) + 1}`);
  return out;
}

export function QuotaCard() {
  const [period, setPeriod] = useState(() => new Date().toISOString().slice(0, 7));
  const [rows, setRows] = useState<Row[]>([]);
  const [users, setUsers] = useState<User[]>([]);
  const [owner, setOwner] = useState('team');
  const [target, setTarget] = useState('');
  const [currency, setCurrency] = useState('USD');
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  const load = useCallback(async () => {
    const r = await apiRequest(`/crm-quota/attainment?period=${period}`, { cache: 'no-store' }).catch(() => null);
    if (!r?.ok) { setError('Could not load quotas'); return; }
    setRows(((await r.json()) as { rows: Row[] }).rows);
  }, [period]);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => {
    void apiRequest('/users').then(async (r) => { if (r.ok) setUsers(((await r.json()) as { users: User[] }).users); }).catch(() => undefined);
  }, []);

  const save = () => start(async () => {
    setError(null);
    const r = await apiRequest('/crm-quota', { method: 'PUT', body: JSON.stringify({ ownerId: owner, period, target: Number(target), currency }) }).catch(() => null);
    if (!r?.ok) { setError(((await r?.json().catch(() => ({}))) as { error?: string } | undefined)?.error ?? 'Could not save the quota'); return; }
    setTarget('');
    await load();
  });

  return (
    <section className="rounded-xl border border-gray-200 bg-white p-5">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <h2 className="flex items-center gap-2 text-sm font-semibold text-gray-900"><Target className="h-4 w-4 text-indigo-600" />Quota attainment</h2>
        <select aria-label="Period" value={period} onChange={(e) => setPeriod(e.target.value)} className="rounded-md border border-gray-300 px-2 py-1 text-sm">
          {periods().map((p) => <option key={p}>{p}</option>)}
        </select>
      </div>
      {error && <p role="alert" className="mb-3 rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}
      <div className="overflow-x-auto">
        <table className="w-full min-w-[640px] text-sm">
          <thead className="text-left text-xs text-gray-500"><tr><th className="py-1">Owner</th><th className="text-right">Quota</th><th className="text-right">Won</th><th className="text-right">Attainment</th><th className="text-right">Commit</th><th className="text-right">Best case</th><th className="text-right">Won + commit</th></tr></thead>
          <tbody className="divide-y divide-gray-100 tabular-nums">
            {rows.map((r) => (
              <tr key={r.ownerId}>
                <td className="py-2">{r.name}{r.excluded > 0 && <span className="block text-xs text-amber-700">{r.excluded} deal(s) left out: no exchange rate to {r.currency}</span>}</td>
                <td className="text-right">{r.target === null ? 'Not set' : fmt(r.target, r.currency)}</td>
                <td className="text-right">{fmt(r.won, r.currency)}</td>
                <td className="text-right font-medium">{r.attainment === null ? '' : `${Math.round(r.attainment * 100)}%`}</td>
                <td className="text-right">{fmt(r.commit, r.currency)}</td>
                <td className="text-right">{fmt(r.bestCase, r.currency)}</td>
                <td className="text-right">{fmt(r.projected, r.currency)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <form onSubmit={(e) => { e.preventDefault(); save(); }} className="mt-4 flex flex-wrap gap-2 border-t border-gray-100 pt-4 text-sm">
        <select aria-label="Quota owner" value={owner} onChange={(e) => setOwner(e.target.value)} className="rounded border border-gray-300 px-2 py-1.5">
          <option value="team">Whole team</option>
          {users.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
        </select>
        <input aria-label="Quota target" type="number" min={0} value={target} onChange={(e) => setTarget(e.target.value)} placeholder="Target" className="w-32 rounded border border-gray-300 px-2 py-1.5" />
        <input aria-label="Currency" value={currency} maxLength={3} onChange={(e) => setCurrency(e.target.value.toUpperCase())} className="w-16 rounded border border-gray-300 px-2 py-1.5" />
        <button type="submit" disabled={pending || target === ''} className="rounded-md bg-indigo-600 px-3 py-1.5 text-xs font-medium text-white disabled:opacity-50">Set quota for {period}</button>
      </form>
      <p className="mt-2 text-xs text-gray-500">A quarter without its own quota adds up its months. Set a target of 0 to remove a quota.</p>
    </section>
  );
}
