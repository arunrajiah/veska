'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import { Download, Lock, Plus, Trash2 } from 'lucide-react';
import { AccessibleModal } from '@/components/accessible-modal.js';
import { apiRequest, apiUrl } from '@/lib/api-client.js';
import { formatCurrency } from '@/lib/currency.js';

type AccountType = 'asset' | 'liability' | 'equity' | 'income' | 'expense';
interface Account { code: string; name: string; type: AccountType; standard: boolean }
export interface Setup { accounts: Account[]; currencies: string[]; defaultCurrency: string; closedThrough: string | null }
interface Line { code: string; name: string; balance: number }
interface ProfitLoss { income: Line[]; expenses: Line[]; totalIncome: number; totalExpenses: number; netProfit: number }
interface Sheet { assets: Line[]; liabilities: Line[]; equity: Line[]; earnings: number; totalAssets: number; totalLiabilities: number; totalEquity: number; balanced: boolean }
interface Trial { rows: Array<{ code: string; name: string; debit: number; credit: number }>; totalDebits: number; totalCredits: number }
interface Aging {
  buckets: Record<string, Record<string, number>>;
  invoices: Array<{ id: string; number: string | null; customer: string; currency: string; due: string; daysLate: number; balance: number }>;
}
interface Entry {
  id: string; journalId: string; accountCode: string; debitAmount: string; creditAmount: string; currency: string;
  description: string; postedAt: string; source: string; referenceType: string | null; referenceId: string | null;
}

const TABS = ['Profit and loss', 'Balance sheet', 'Trial balance', 'Who owes you', 'Journal', 'Accounts'] as const;
type Tab = (typeof TABS)[number];
const TYPES: AccountType[] = ['asset', 'liability', 'equity', 'income', 'expense'];
const PAGE = 100;

const field = 'px-3 py-2 text-sm bg-white border border-gray-200 rounded-lg text-gray-900 focus:outline-none focus:ring-1 focus:ring-gray-400';
const primary = 'inline-flex items-center gap-1.5 text-sm px-4 py-2 rounded-lg bg-gray-900 text-white hover:bg-gray-700 disabled:opacity-50';
const secondary = 'inline-flex items-center gap-1.5 text-sm px-4 py-2 rounded-lg border border-gray-200 text-gray-700 hover:bg-gray-50 disabled:opacity-50';
const card = 'bg-white border border-gray-200 rounded-xl overflow-hidden';

const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
function periods(): Array<[string, string, string]> {
  const now = new Date();
  const y = now.getFullYear();
  const m = now.getMonth();
  const q = Math.floor(m / 3) * 3;
  return [
    ['This month', iso(new Date(y, m, 1)), iso(now)],
    ['Last month', iso(new Date(y, m - 1, 1)), iso(new Date(y, m, 0))],
    ['This quarter', iso(new Date(y, q, 1)), iso(now)],
    ['This year', `${y}-01-01`, iso(now)],
    ['Last year', `${y - 1}-01-01`, `${y - 1}-12-31`],
  ];
}

async function send(path: string, method: string, body?: unknown): Promise<string | null> {
  const res = await apiRequest(path, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  if (res.ok) return null;
  const data = (await res.json().catch(() => ({}))) as { error?: unknown };
  return typeof data.error === 'string' ? data.error : 'That did not work. Check what you entered.';
}

/** Loads a report again whenever its address changes. */
function useReport<T>(path: string | null, version: number): { data: T | null; failed: boolean } {
  const [state, setState] = useState<{ path: string; data: T | null; failed: boolean } | null>(null);
  useEffect(() => {
    if (!path) return;
    let live = true;
    apiRequest(path)
      .then(async (r) => (r.ok ? ((await r.json()) as T) : null))
      .catch(() => null)
      .then((data) => { if (live) setState({ path, data, failed: data === null }); });
    return () => { live = false; };
  }, [path, version]);
  return state && state.path === path ? state : { data: null, failed: false };
}

function Section({ title, lines, total, money }: { title: string; lines: Line[]; total: number; money: (n: number) => string }) {
  return (
    <tbody>
      <tr className="bg-gray-50 border-b border-gray-100">
        <th colSpan={2} className="text-left px-5 py-2 text-xs font-semibold text-gray-500">{title}</th>
      </tr>
      {lines.map((l) => (
        <tr key={l.code} className="border-b border-gray-50">
          <td className="px-5 py-2.5 text-gray-700"><span className="text-gray-400 mr-3 tabular-nums">{l.code}</span>{l.name}</td>
          <td className="px-5 py-2.5 text-right text-gray-900 tabular-nums">{money(l.balance)}</td>
        </tr>
      ))}
      {!lines.length && <tr className="border-b border-gray-50"><td colSpan={2} className="px-5 py-2.5 text-gray-400">Nothing in this period</td></tr>}
      <tr className="border-b border-gray-200">
        <td className="px-5 py-2.5 font-medium text-gray-900">Total {title.toLowerCase()}</td>
        <td className="px-5 py-2.5 text-right font-medium text-gray-900 tabular-nums">{money(total)}</td>
      </tr>
    </tbody>
  );
}

export function AccountingClient({ setup }: { setup: Setup }) {
  const router = useRouter();
  const [tab, setTab] = useState<Tab>('Profit and loss');
  const [currency, setCurrency] = useState(setup.defaultCurrency);
  const [[from, to], setRange] = useState<[string, string]>(() => { const p = periods()[3]!; return [p[1], p[2]]; });
  const [offset, setOffset] = useState(0);
  const [version, setVersion] = useState(0);
  const [dialog, setDialog] = useState<'journal' | 'close' | 'account' | null>(null);
  const [notice, setNotice] = useState<{ text: string; bad: boolean } | null>(null);

  const money = useCallback((n: number) => formatCurrency(n, currency), [currency]);
  const names = new Map(setup.accounts.map((a) => [a.code, a.name]));
  const q = `currency=${currency}&to=${to}`;
  const pl = useReport<ProfitLoss>(tab === 'Profit and loss' ? `finance/statements/profit-loss?${q}&from=${from}` : null, version);
  const bs = useReport<Sheet>(tab === 'Balance sheet' ? `finance/statements/balance-sheet?${q}` : null, version);
  const tb = useReport<Trial>(tab === 'Trial balance' ? `finance/statements/trial-balance?${q}` : null, version);
  const ar = useReport<Aging>(tab === 'Who owes you' ? 'finance/statements/receivables' : null, version);
  const jr = useReport<Entry[]>(tab === 'Journal' ? `finance/ledger?${q}&from=${from}&limit=${PAGE}&offset=${offset}` : null, version);
  const current = { 'Profit and loss': pl, 'Balance sheet': bs, 'Trial balance': tb, 'Who owes you': ar, Journal: jr, Accounts: null }[tab];

  const saved = (text: string) => {
    setDialog(null);
    setNotice({ text, bad: false });
    setVersion((v) => v + 1);
    router.refresh();
  };
  const act = async (text: string, path: string, method: string, body?: unknown) => {
    const error = await send(path, method, body);
    if (error) setNotice({ text: error, bad: true });
    else saved(text);
  };

  const chosen = periods().find(([, a, b]) => a === from && b === to)?.[0] ?? '';
  const usesFrom = tab === 'Profit and loss' || tab === 'Journal';
  const usesDates = usesFrom || tab === 'Balance sheet' || tab === 'Trial balance';
  const currencies = setup.currencies.length ? setup.currencies : [setup.defaultCurrency];

  return (
    <div className="px-4 sm:px-8 py-8 max-w-5xl">
      <div className="flex flex-wrap items-start justify-between gap-3 mb-6">
        <div>
          <h1 className="text-2xl font-semibold text-gray-900">Accounting</h1>
          <p className="text-sm text-gray-500 mt-1">Invoices, expenses, bills and payroll post here on their own.</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button type="button" className={secondary} onClick={() => setDialog('close')}>
            <Lock size={14} /> {setup.closedThrough ? `Closed up to ${setup.closedThrough}` : 'Close the books'}
          </button>
          <a className={secondary} href={apiUrl(`finance/ledger/export?${q}&from=${from}`)}><Download size={14} /> Export CSV</a>
          <button type="button" className={primary} onClick={() => setDialog('journal')}><Plus size={14} /> Journal entry</button>
        </div>
      </div>

      {notice && (
        <p role="status" className={`mb-4 text-sm px-4 py-2 rounded-lg ${notice.bad ? 'bg-red-50 text-red-700' : 'bg-green-50 text-green-700'}`}>{notice.text}</p>
      )}

      <div role="tablist" className="flex gap-1 border-b border-gray-200 mb-4 overflow-x-auto">
        {TABS.map((t) => (
          <button
            key={t} type="button" role="tab" aria-selected={t === tab} onClick={() => { setTab(t); setOffset(0); }}
            className={`px-3 py-2 text-sm whitespace-nowrap border-b-2 -mb-px ${t === tab ? 'border-gray-900 text-gray-900 font-medium' : 'border-transparent text-gray-500 hover:text-gray-900'}`}
          >
            {t}
          </button>
        ))}
      </div>

      {usesDates && (
        <div className="flex flex-wrap items-center gap-2 mb-4">
          {usesFrom && (
            <select aria-label="Period" className={field} value={chosen} onChange={(e) => { const p = periods().find(([n]) => n === e.target.value); if (p) { setRange([p[1], p[2]]); setOffset(0); } }}>
              {!chosen && <option value="">Custom</option>}
              {periods().map(([n]) => <option key={n}>{n}</option>)}
            </select>
          )}
          {usesFrom && <input aria-label="From" type="date" className={field} value={from} onChange={(e) => e.target.value && setRange([e.target.value, to])} />}
          <span className="text-sm text-gray-500">{usesFrom ? 'to' : 'As of'}</span>
          <input aria-label="To" type="date" className={field} value={to} onChange={(e) => e.target.value && setRange([from, e.target.value])} />
          {currencies.length > 1 && (
            <select aria-label="Currency" className={field} value={currency} onChange={(e) => setCurrency(e.target.value)}>
              {currencies.map((c) => <option key={c}>{c}</option>)}
            </select>
          )}
        </div>
      )}

      {current?.failed && <p className="text-sm text-red-600">This report could not be loaded.</p>}
      {current && !current.failed && !current.data && <p className="text-sm text-gray-400">Loading…</p>}

      {pl.data && (
        <div className={card}>
          <table className="w-full text-sm">
            <Section title="Income" lines={pl.data.income} total={pl.data.totalIncome} money={money} />
            <Section title="Expenses" lines={pl.data.expenses} total={pl.data.totalExpenses} money={money} />
            <tbody>
              <tr>
                <td className="px-5 py-4 font-semibold text-gray-900">Net {pl.data.netProfit < 0 ? 'loss' : 'profit'}</td>
                <td className={`px-5 py-4 text-right font-semibold tabular-nums ${pl.data.netProfit < 0 ? 'text-red-600' : 'text-green-700'}`}>{money(pl.data.netProfit)}</td>
              </tr>
            </tbody>
          </table>
        </div>
      )}

      {bs.data && (
        <div className={card}>
          <table className="w-full text-sm">
            <Section title="Assets" lines={bs.data.assets} total={bs.data.totalAssets} money={money} />
            <Section title="Liabilities" lines={bs.data.liabilities} total={bs.data.totalLiabilities} money={money} />
            <Section title="Equity" lines={[...bs.data.equity, { code: '', name: 'Profit so far', balance: bs.data.earnings }]} total={bs.data.totalEquity} money={money} />
          </table>
          <p className={`px-5 py-3 text-xs ${bs.data.balanced ? 'text-gray-500' : 'text-red-600'}`}>
            {bs.data.balanced ? 'Assets equal liabilities plus equity.' : 'Assets do not equal liabilities plus equity. Look for an old journal that does not balance.'}
          </p>
        </div>
      )}

      {tb.data && (
        <div className={card}>
          <table className="w-full text-sm">
            <thead><tr className="bg-gray-50 border-b border-gray-100 text-xs text-gray-500">
              <th className="text-left px-5 py-2.5 font-medium">Account</th><th className="text-right px-5 py-2.5 font-medium">Debit</th><th className="text-right px-5 py-2.5 font-medium">Credit</th>
            </tr></thead>
            <tbody>
              {tb.data.rows.map((r) => (
                <tr key={r.code} className="border-b border-gray-50">
                  <td className="px-5 py-2.5 text-gray-700"><span className="text-gray-400 mr-3 tabular-nums">{r.code}</span>{r.name}</td>
                  <td className="px-5 py-2.5 text-right text-gray-900 tabular-nums">{r.debit ? money(r.debit) : ''}</td>
                  <td className="px-5 py-2.5 text-right text-gray-900 tabular-nums">{r.credit ? money(r.credit) : ''}</td>
                </tr>
              ))}
              <tr>
                <td className="px-5 py-3 font-semibold text-gray-900">Total</td>
                <td className="px-5 py-3 text-right font-semibold text-gray-900 tabular-nums">{money(tb.data.totalDebits)}</td>
                <td className="px-5 py-3 text-right font-semibold text-gray-900 tabular-nums">{money(tb.data.totalCredits)}</td>
              </tr>
            </tbody>
          </table>
        </div>
      )}

      {ar.data && (
        <div className="space-y-4">
          {Object.entries(ar.data.buckets).map(([cur, b]) => (
            <div key={cur} className="grid grid-cols-2 md:grid-cols-6 gap-3">
              {([['total', `Total ${cur}`], ['current', 'Not due yet'], ['1-30', '1 to 30 days late'], ['31-60', '31 to 60 days'], ['61-90', '61 to 90 days'], ['90+', 'Over 90 days']] as const).map(([k, label]) => (
                <div key={k} className="bg-white border border-gray-200 rounded-xl p-4">
                  <p className="text-xs text-gray-500 mb-1">{label}</p>
                  <p className={`text-base font-semibold tabular-nums ${k === '90+' && b[k] ? 'text-red-600' : 'text-gray-900'}`}>{formatCurrency(b[k] ?? 0, cur)}</p>
                </div>
              ))}
            </div>
          ))}
          <div className={card}>
            {ar.data.invoices.length ? (
              <table className="w-full text-sm">
                <thead><tr className="bg-gray-50 border-b border-gray-100 text-xs text-gray-500">
                  <th className="text-left px-5 py-2.5 font-medium">Invoice</th><th className="text-left px-5 py-2.5 font-medium">Customer</th>
                  <th className="text-left px-5 py-2.5 font-medium">Due</th><th className="text-right px-5 py-2.5 font-medium">Owed</th>
                </tr></thead>
                <tbody>
                  {ar.data.invoices.map((i) => (
                    <tr key={i.id} className="border-b border-gray-50 last:border-0">
                      <td className="px-5 py-2.5"><Link className="text-indigo-600 hover:underline" href={`/dashboard/finance/invoices/${i.id}`}>{i.number ?? 'Invoice'}</Link></td>
                      <td className="px-5 py-2.5 text-gray-700">{i.customer}</td>
                      <td className="px-5 py-2.5 text-gray-700">{i.due}{i.daysLate > 0 && <span className="ml-2 text-xs text-red-600">{i.daysLate} {i.daysLate === 1 ? 'day' : 'days'} late</span>}</td>
                      <td className="px-5 py-2.5 text-right text-gray-900 tabular-nums">{formatCurrency(i.balance, i.currency)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : <p className="px-5 py-8 text-sm text-gray-500 text-center">Nobody owes you anything.</p>}
          </div>
        </div>
      )}

      {jr.data && (
        <>
          <div className={card}>
            {jr.data.length ? (
              <table className="w-full text-sm">
                <thead><tr className="bg-gray-50 border-b border-gray-100 text-xs text-gray-500">
                  <th className="text-left px-5 py-2.5 font-medium">Date</th><th className="text-left px-5 py-2.5 font-medium">Entry</th><th className="text-left px-5 py-2.5 font-medium">Account</th>
                  <th className="text-right px-5 py-2.5 font-medium">Debit</th><th className="text-right px-5 py-2.5 font-medium">Credit</th><th />
                </tr></thead>
                <tbody>
                  {jr.data.map((e, n) => {
                    const first = jr.data![n - 1]?.journalId !== e.journalId;
                    return (
                      <tr key={e.id} className={first && n ? 'border-t border-gray-200' : ''}>
                        <td className="px-5 py-2 text-gray-500 whitespace-nowrap tabular-nums">{first && e.postedAt.slice(0, 10)}</td>
                        <td className="px-5 py-2 text-gray-700">
                          {first && (e.referenceType === 'Invoice' && e.referenceId
                            ? <Link className="hover:underline" href={`/dashboard/finance/invoices/${e.referenceId}`}>{e.description}</Link> : e.description)}
                        </td>
                        <td className="px-5 py-2 text-gray-700"><span className="text-gray-400 mr-2 tabular-nums">{e.accountCode}</span>{names.get(e.accountCode)}</td>
                        <td className="px-5 py-2 text-right text-gray-900 tabular-nums">{Number(e.debitAmount) ? money(Number(e.debitAmount) / 100) : ''}</td>
                        <td className="px-5 py-2 text-right text-gray-900 tabular-nums">{Number(e.creditAmount) ? money(Number(e.creditAmount) / 100) : ''}</td>
                        <td className="px-5 py-2 text-right">
                          {first && e.source === 'manual' && !e.description.startsWith('Reversal of') && (
                            <button type="button" className="text-xs text-gray-500 hover:text-gray-900 underline"
                              onClick={() => { if (window.confirm('Post the opposite entry today to undo this one?')) void act('Entry reversed', `finance/journal/${e.journalId}/reverse`, 'POST'); }}>
                              Reverse
                            </button>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            ) : <p className="px-5 py-8 text-sm text-gray-500 text-center">No entries in this period.</p>}
          </div>
          <div className="flex justify-end gap-2 mt-3">
            {offset > 0 && <button type="button" className={secondary} onClick={() => setOffset(offset - PAGE)}>Newer</button>}
            {jr.data.length === PAGE && <button type="button" className={secondary} onClick={() => setOffset(offset + PAGE)}>Older</button>}
          </div>
        </>
      )}

      {tab === 'Accounts' && (
        <>
          <div className="flex justify-end mb-3"><button type="button" className={secondary} onClick={() => setDialog('account')}><Plus size={14} /> Add account</button></div>
          <div className={card}>
            <table className="w-full text-sm">
              <tbody>
                {setup.accounts.map((a) => (
                  <tr key={a.code} className="border-b border-gray-50 last:border-0">
                    <td className="px-5 py-2.5 text-gray-400 tabular-nums w-20">{a.code}</td>
                    <td className="px-5 py-2.5 text-gray-900">{a.name}</td>
                    <td className="px-5 py-2.5 text-gray-500 capitalize">{a.type}</td>
                    <td className="px-5 py-2.5 text-right">
                      {!a.standard && (
                        <button type="button" aria-label={`Remove ${a.name}`} className="text-gray-400 hover:text-red-600" onClick={() => void act('Account removed', `finance/accounts/${a.code}`, 'DELETE')}><Trash2 size={14} /></button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}

      {dialog === 'journal' && <JournalDialog accounts={setup.accounts} currency={currency} onClose={() => setDialog(null)} onSaved={() => saved('Entry posted')} />}
      {dialog === 'close' && <CloseDialog closed={setup.closedThrough} onClose={() => setDialog(null)} onSaved={saved} />}
      {dialog === 'account' && <AccountDialog onClose={() => setDialog(null)} onSaved={() => saved('Account added')} />}
    </div>
  );
}

function Actions({ error, saving, label, onClose, disabled }: { error: string; saving: boolean; label: string; onClose: () => void; disabled?: boolean }) {
  return (
    <>
      {error && <p className="text-sm text-red-600">{error}</p>}
      <div className="flex justify-end gap-2">
        <button type="button" className={secondary} onClick={onClose}>Cancel</button>
        <button type="submit" className={primary} disabled={saving || disabled}>{saving ? 'Saving…' : label}</button>
      </div>
    </>
  );
}

function useSave(onSaved: () => void) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const save = async (path: string, method: string, body: unknown) => {
    setSaving(true);
    const problem = await send(path, method, body);
    setSaving(false);
    if (problem) setError(problem);
    else onSaved();
  };
  return { saving, error, save };
}

function JournalDialog({ accounts, currency, onClose, onSaved }: { accounts: Account[]; currency: string; onClose: () => void; onSaved: () => void }) {
  const blank = { account: '', debit: '', credit: '' };
  const [description, setDescription] = useState('');
  const [date, setDate] = useState(iso(new Date()));
  const [lines, setLines] = useState([blank, blank]);
  const { saving, error, save } = useSave(onSaved);
  const total = (k: 'debit' | 'credit') => Math.round(lines.reduce((n, l) => n + Number(l[k] || 0), 0) * 100) / 100;
  const difference = Math.round((total('debit') - total('credit')) * 100) / 100;
  const set = (i: number, patch: Partial<typeof blank>) => setLines((prev) => prev.map((l, n) => (n === i ? { ...l, ...patch } : l)));

  return (
    <AccessibleModal open onClose={onClose} title="Journal entry">
      <form className="p-6 max-h-[85vh] overflow-y-auto space-y-4" onSubmit={(e) => {
        e.preventDefault();
        void save('finance/journal', 'POST', {
          description, currency, posted_at: date,
          entries: lines.filter((l) => l.account).map((l) => ({ account_code: l.account, debit_amount: Number(l.debit || 0), credit_amount: Number(l.credit || 0) })),
        });
      }}>
        <h2 className="text-lg font-semibold text-gray-900">Journal entry</h2>
        <div className="flex gap-2">
          <input aria-label="Description" required placeholder="What is this for?" className={`${field} flex-1 min-w-0`} value={description} onChange={(e) => setDescription(e.target.value)} />
          <input aria-label="Date" required type="date" className={field} value={date} onChange={(e) => setDate(e.target.value)} />
        </div>
        {lines.map((l, i) => (
          <div key={i} className="flex gap-2">
            <select aria-label={`Account ${i + 1}`} className={`${field} flex-1 min-w-0`} value={l.account} onChange={(e) => set(i, { account: e.target.value })}>
              <option value="">Choose an account</option>
              {accounts.map((a) => <option key={a.code} value={a.code}>{a.code} {a.name}</option>)}
            </select>
            <input aria-label={`Debit ${i + 1}`} type="number" min="0" step="0.01" placeholder="Debit" className={`${field} w-24`} value={l.debit} onChange={(e) => set(i, { debit: e.target.value, credit: '' })} />
            <input aria-label={`Credit ${i + 1}`} type="number" min="0" step="0.01" placeholder="Credit" className={`${field} w-24`} value={l.credit} onChange={(e) => set(i, { credit: e.target.value, debit: '' })} />
          </div>
        ))}
        <div className="flex justify-between text-sm">
          <button type="button" className="text-gray-500 hover:text-gray-900" onClick={() => setLines((p) => [...p, blank])}>Add a line</button>
          <span className={difference ? 'text-red-600' : 'text-gray-500'}>
            {difference ? `${formatCurrency(Math.abs(difference), currency)} missing on the ${difference > 0 ? 'credit' : 'debit'} side` : 'Balanced'}
          </span>
        </div>
        <Actions error={error} saving={saving} label="Post entry" onClose={onClose} disabled={difference !== 0 || total('debit') === 0} />
      </form>
    </AccessibleModal>
  );
}

function CloseDialog({ closed, onClose, onSaved }: { closed: string | null; onClose: () => void; onSaved: (text: string) => void }) {
  const [through, setThrough] = useState(closed ?? iso(new Date(new Date().getFullYear(), new Date().getMonth(), 0)));
  const [reopen, setReopen] = useState(false);
  const { saving, error, save } = useSave(() => onSaved(reopen ? 'The books are open again' : `Closed up to ${through}`));
  return (
    <AccessibleModal open onClose={onClose} title="Close the books">
      <form className="p-6 max-h-[85vh] overflow-y-auto space-y-4" onSubmit={(e) => { e.preventDefault(); void save('finance/books/close', 'PUT', { through: reopen ? null : through }); }}>
        <h2 className="text-lg font-semibold text-gray-900">Close the books</h2>
        <p className="text-sm text-gray-600">Reports up to this day stop changing. Later corrections to older documents are posted today instead.</p>
        <input aria-label="Close up to" type="date" required disabled={reopen} className={`${field} w-full disabled:opacity-50`} value={through} onChange={(e) => setThrough(e.target.value)} />
        {closed && <label className="flex items-center gap-2 text-sm text-gray-700"><input type="checkbox" checked={reopen} onChange={(e) => setReopen(e.target.checked)} /> Open all periods again</label>}
        <Actions error={error} saving={saving} label={reopen ? 'Open the books' : 'Close the books'} onClose={onClose} />
      </form>
    </AccessibleModal>
  );
}

function AccountDialog({ onClose, onSaved }: { onClose: () => void; onSaved: () => void }) {
  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [type, setType] = useState<AccountType>('expense');
  const { saving, error, save } = useSave(onSaved);
  return (
    <AccessibleModal open onClose={onClose} title="Add account">
      <form className="p-6 max-h-[85vh] overflow-y-auto space-y-4" onSubmit={(e) => { e.preventDefault(); void save(`finance/accounts/${encodeURIComponent(code)}`, 'PUT', { name, type }); }}>
        <h2 className="text-lg font-semibold text-gray-900">Add account</h2>
        <input aria-label="Code" required inputMode="numeric" pattern="[0-9]{3,8}" title="3 to 8 digits" placeholder="Code, for example 6150" className={`${field} w-full`} value={code} onChange={(e) => setCode(e.target.value)} />
        <input aria-label="Name" required placeholder="Name, for example Train tickets" className={`${field} w-full`} value={name} onChange={(e) => setName(e.target.value)} />
        <select aria-label="Type" className={`${field} w-full capitalize`} value={type} onChange={(e) => setType(e.target.value as AccountType)}>
          {TYPES.map((t) => <option key={t} value={t}>{t}</option>)}
        </select>
        <Actions error={error} saving={saving} label="Add account" onClose={onClose} />
      </form>
    </AccessibleModal>
  );
}
