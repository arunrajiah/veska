'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { CheckCheck, Plus, Sparkles, Trash2, Upload } from 'lucide-react';
import { AccessibleModal } from '@/components/accessible-modal.js';
import { apiRequest } from '@/lib/api-client.js';
import { formatCurrency } from '@/lib/currency.js';

export interface Account { code: string; name: string; type: string }
interface BankAccount { id: string; name: string; currency: string; openingDay: string; balance: number; toReview: number; lastDay: string | null }
interface Difference { currency: string; bank: number; books: number; toReview: number; ignored: number; onlyInBooks: number; other: number }
interface Suggestion { type: 'entry' | 'document'; id: string; label: string; amount: number; reason: string; sure: boolean }
interface Line {
  id: string; day: string; amount: number; description: string; byRule: boolean; aiAccountCode: string | null; suggestions: Suggestion[];
  settledWith: Array<{ type: string; label: string; id?: string; entityType?: string }>;
}
interface Lines { total: number; sure: number; lines: Line[] }
interface Rule { id: string; contains: string; direction: 'any' | 'in' | 'out'; accountCode: string }
interface Entry { id: string; day: string; amount: number; description: string }
interface Columns { day: number; description: number[]; amount?: number; debit?: number; credit?: number }
interface Preview { count: number; tooOld: number; skipped: number; header?: string[]; columns?: Columns; ambiguousDates?: boolean; sample: Array<{ day: string; amount: number; description: string }> }

const TABS = ['To review', 'Done', 'Ignored', 'Only in the books', 'Rules'] as const;
type Tab = (typeof TABS)[number];
const STATUS: Partial<Record<Tab, string>> = { 'To review': 'new', Done: 'settled', Ignored: 'ignored' };
const PAGE = 50;

const field = 'px-3 py-2 text-sm bg-white border border-gray-200 rounded-lg text-gray-900 focus:outline-none focus:ring-1 focus:ring-gray-400';
const primary = 'inline-flex items-center gap-1.5 text-sm px-4 py-2 rounded-lg bg-gray-900 text-white hover:bg-gray-700 disabled:opacity-50';
const secondary = 'inline-flex items-center gap-1.5 text-sm px-4 py-2 rounded-lg border border-gray-200 text-gray-700 hover:bg-gray-50 disabled:opacity-50';
const small = 'text-xs px-3 py-1.5 rounded-lg border border-gray-200 text-gray-700 hover:bg-gray-50 disabled:opacity-50';
const link = 'text-xs text-gray-500 hover:text-gray-900 underline disabled:opacity-50';
const card = 'bg-white border border-gray-200 rounded-xl overflow-hidden';

type Result<T> = { data: T; error?: undefined } | { data?: undefined; error: string };
async function call<T>(path: string, method = 'GET', body?: unknown): Promise<Result<T>> {
  const res = await apiRequest(path, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }).catch(() => null);
  if (!res) return { error: 'Veska could not be reached. Try again.' };
  const data = (await res.json().catch(() => ({}))) as T & { error?: unknown };
  return res.ok ? { data } : { error: typeof data.error === 'string' ? data.error : 'That did not work. Check what you entered.' };
}

const TYPE_ORDER = ['expense', 'income', 'liability', 'asset', 'equity'];
function AccountSelect({ ledger, value, onChange, label, className = '' }: { ledger: Account[]; value: string; onChange: (code: string) => void; label: string; className?: string }) {
  return (
    <select aria-label={label} className={`${field} ${className}`} value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="">Choose an account</option>
      {TYPE_ORDER.map((t) => (
        <optgroup key={t} label={t[0]!.toUpperCase() + t.slice(1)}>
          {ledger.filter((a) => a.type === t && a.code !== '1000').map((a) => <option key={a.code} value={a.code}>{a.name}</option>)}
        </optgroup>
      ))}
    </select>
  );
}

export function BankClient({ ledger, defaultCurrency }: { ledger: Account[]; defaultCurrency: string }) {
  const [accounts, setAccounts] = useState<BankAccount[] | null>(null);
  const [differences, setDifferences] = useState<Difference[]>([]);
  const [chosen, setChosen] = useState('');
  const [tab, setTab] = useState<Tab>('To review');
  const [offset, setOffset] = useState(0);
  const [search, setSearch] = useState('');
  const [list, setList] = useState<Lines | null>(null);
  const [rules, setRules] = useState<Rule[]>([]);
  const [entries, setEntries] = useState<Entry[]>([]);
  const [dialog, setDialog] = useState<'account' | 'import' | Line | null>(null);
  const [notice, setNotice] = useState<{ text: string; bad: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const [version, setVersion] = useState(0);

  const account = accounts?.find((a) => a.id === chosen) ?? accounts?.[0];
  const accountId = account?.id;
  const currency = account?.currency ?? defaultCurrency;
  const names = new Map(ledger.map((a) => [a.code, a.name]));
  const difference = differences.find((d) => d.currency === currency);
  const money = (n: number) => formatCurrency(n, currency);

  useEffect(() => {
    let live = true;
    void call<{ accounts: BankAccount[]; differences: Difference[] }>('finance/bank').then((r) => {
      if (!live) return;
      setAccounts(r.data?.accounts ?? []);
      setDifferences(r.data?.differences ?? []);
      if (r.error) setNotice({ text: r.error, bad: true });
    });
    return () => { live = false; };
  }, [version]);

  useEffect(() => {
    if (!accountId) return;
    let live = true;
    const status = STATUS[tab];
    const timer = setTimeout(() => {
      void (async () => {
        if (status) {
          const r = await call<Lines>(`finance/bank/${accountId}/lines?status=${status}&limit=${PAGE}&offset=${offset}${search ? `&q=${encodeURIComponent(search)}` : ''}`);
          if (live) setList(r.data ?? { total: 0, sure: 0, lines: [] });
        } else if (tab === 'Rules') {
          const r = await call<Rule[]>('finance/bank/rules');
          if (live) setRules(r.data ?? []);
        } else {
          const r = await call<Entry[]>(`finance/bank/unclaimed?currency=${currency}`);
          if (live) setEntries(r.data ?? []);
        }
      })();
    }, search ? 250 : 0);
    return () => { live = false; clearTimeout(timer); };
  }, [accountId, tab, offset, search, currency, version]);

  const done = useCallback((text: string) => { setDialog(null); setNotice({ text, bad: false }); setVersion((v) => v + 1); }, []);
  const act = async (path: string, method: string, body: unknown, text: string | ((d: Record<string, unknown>) => string)) => {
    setBusy(true);
    const r = await call<Record<string, unknown>>(path, method, body);
    setBusy(false);
    if (r.error !== undefined) setNotice({ text: r.error, bad: true });
    else done(typeof text === 'string' ? text : text(r.data));
  };
  const settle = (line: Line, parts: unknown[]) => act(`finance/bank/lines/${line.id}/settle`, 'POST', { with: parts }, 'Line booked');
  const show = (t: Tab) => { setTab(t); setOffset(0); setSearch(''); setList(null); };

  return (
    <div className="px-4 sm:px-8 py-8 max-w-5xl">
      <div className="flex flex-wrap items-start justify-between gap-3 mb-6">
        <div>
          <h1 className="text-2xl font-semibold text-gray-900">Bank</h1>
          <p className="text-sm text-gray-500 mt-1">Import statements and match each line to an invoice, a bill or an account.</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button type="button" className={secondary} onClick={() => setDialog('account')}><Plus size={14} /> Add bank account</button>
          {account && <button type="button" className={primary} onClick={() => setDialog('import')}><Upload size={14} /> Import statement</button>}
        </div>
      </div>

      {notice && <p role={notice.bad ? 'alert' : 'status'} className={`mb-4 text-sm px-4 py-2 rounded-lg ${notice.bad ? 'bg-red-50 text-red-700' : 'bg-green-50 text-green-700'}`}>{notice.text}</p>}
      {!accounts && <p className="text-sm text-gray-500">Loading…</p>}
      {accounts && !accounts.length && (
        <div className={`${card} px-6 py-12 text-center`}>
          <p className="text-sm text-gray-900 font-medium">No bank account yet</p>
          <p className="text-sm text-gray-500 mt-1">Add one, then import a statement you downloaded from your bank (CSV, OFX or CAMT.053).</p>
        </div>
      )}

      {account && accounts && (
        <>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 mb-4">
            {accounts.map((a) => (
              <button key={a.id} type="button" aria-pressed={a.id === account.id} onClick={() => { setChosen(a.id); show('To review'); }}
                className={`text-left bg-white border rounded-xl px-5 py-4 ${a.id === account.id ? 'border-gray-900' : 'border-gray-200 hover:border-gray-400'}`}>
                <span className="block text-sm text-gray-500">{a.name}</span>
                <span className="block text-xl font-semibold text-gray-900 tabular-nums">{formatCurrency(a.balance, a.currency)}</span>
                <span className="block text-xs text-gray-500 mt-1">{a.lastDay ? `Up to ${a.lastDay}` : 'No statement yet'}{a.toReview > 0 && ` · ${a.toReview} to review`}</span>
              </button>
            ))}
          </div>

          {difference && <Reconciled d={difference} money={money} />}

          <div role="tablist" className="flex gap-1 border-b border-gray-200 my-4 overflow-x-auto">
            {TABS.map((t) => (
              <button key={t} type="button" role="tab" aria-selected={t === tab} onClick={() => show(t)}
                className={`px-3 py-2 text-sm whitespace-nowrap border-b-2 -mb-px ${t === tab ? 'border-gray-900 text-gray-900 font-medium' : 'border-transparent text-gray-500 hover:text-gray-900'}`}>{t}</button>
            ))}
          </div>

          {STATUS[tab] && (
            <>
              <div className="flex flex-wrap items-center gap-2 mb-3">
                <input aria-label="Search" placeholder="Search descriptions" className={field} value={search} onChange={(e) => { setSearch(e.target.value); setOffset(0); }} />
                {tab === 'To review' && !!list?.total && (
                  <div className="flex flex-wrap gap-2 ml-auto">
                    <button type="button" disabled={busy} className={secondary} title="Sends descriptions and amounts to your AI provider"
                      onClick={() => void act(`finance/bank/${account.id}/categorise`, 'POST', {}, (d) => (Number(d['suggested']) ? `${String(d['suggested'])} account(s) suggested. Nothing is booked until you accept.` : 'No new suggestions'))}>
                      <Sparkles size={14} /> Suggest accounts
                    </button>
                    {list.sure > 0 && (
                      <button type="button" disabled={busy} className={primary} onClick={() => void act(`finance/bank/${account.id}/accept`, 'POST', {}, (d) => `${String(d['accepted'])} line(s) matched`)}>
                        <CheckCheck size={14} /> Accept {list.sure} clear {list.sure === 1 ? 'match' : 'matches'}
                      </button>
                    )}
                  </div>
                )}
              </div>
              {!list ? <p className="text-sm text-gray-500">Loading…</p> : (
                <div className={card}>
                  {!list.lines.length && <p className="px-5 py-8 text-sm text-gray-500 text-center">{search ? 'Nothing found.' : tab === 'To review' ? 'Nothing to review.' : 'Nothing here yet.'}</p>}
                  <ul className="divide-y divide-gray-100">
                    {list.lines.map((l) => (
                      <li key={l.id} className="px-5 py-3">
                        <div className="flex items-baseline gap-4">
                          <span className="text-xs text-gray-500 tabular-nums whitespace-nowrap">{l.day}</span>
                          <span className="text-sm text-gray-900 flex-1 min-w-0 break-words">{l.description}</span>
                          <span className={`text-sm font-medium tabular-nums whitespace-nowrap ${l.amount > 0 ? 'text-green-700' : 'text-gray-900'}`}>{money(l.amount)}</span>
                        </div>
                        {tab === 'To review' ? (
                          <Decide key={`${l.id}${l.aiAccountCode ?? ''}`} line={l} ledger={ledger} names={names} busy={busy} settle={settle}
                            onMore={() => setDialog(l)} onIgnore={() => void act(`finance/bank/lines/${l.id}/ignore`, 'POST', {}, 'Line ignored')} />
                        ) : (
                          <div className="flex items-center gap-3 mt-1 text-xs text-gray-500">
                            <span className="flex-1">
                              {tab === 'Ignored' ? 'Not booked' : l.settledWith.map((s, i) => (
                                <span key={i}>{i > 0 && ' + '}{s.entityType === 'Invoice' && s.id ? <Link className="hover:underline" href={`/dashboard/finance/invoices/${s.id}`}>{s.label}</Link> : s.label}</span>
                              ))}
                              {l.byRule && ' (by a rule)'}
                            </span>
                            <button type="button" disabled={busy} className={link} onClick={() => void act(`finance/bank/lines/${l.id}/undo`, 'POST', {}, 'Line is back under To review')}>Undo</button>
                          </div>
                        )}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              {!!list && list.total > PAGE && (
                <div className="flex items-center justify-end gap-2 mt-3 text-sm text-gray-500">
                  {offset + 1} to {Math.min(offset + PAGE, list.total)} of {list.total}
                  <button type="button" className={small} disabled={!offset} onClick={() => setOffset(offset - PAGE)}>Newer</button>
                  <button type="button" className={small} disabled={offset + PAGE >= list.total} onClick={() => setOffset(offset + PAGE)}>Older</button>
                </div>
              )}
            </>
          )}

          {tab === 'Only in the books' && (
            <div className={card}>
              <p className="px-5 py-3 text-sm text-gray-500 border-b border-gray-100">Payments recorded in Veska that are on no {currency} statement yet. Recent ones usually turn up on the next statement.</p>
              {!entries.length && <p className="px-5 py-8 text-sm text-gray-500 text-center">Everything in the books is on a statement.</p>}
              <ul className="divide-y divide-gray-100">
                {entries.map((e) => (
                  <li key={e.id} className="px-5 py-3 flex items-baseline gap-4 text-sm">
                    <span className="text-xs text-gray-500 tabular-nums">{e.day}</span><span className="flex-1 text-gray-900">{e.description}</span><span className="tabular-nums text-gray-900">{money(e.amount)}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {tab === 'Rules' && <Rules rules={rules} ledger={ledger} names={names} busy={busy} act={act} />}

          <p className="mt-6 text-right">
            <button type="button" className={link} disabled={busy} onClick={() => { if (window.confirm(`Remove ${account.name} and its imported lines?`)) void act(`finance/bank/${account.id}`, 'DELETE', undefined, 'Bank account removed'); }}>Remove {account.name}</button>
          </p>
        </>
      )}

      {dialog === 'account' && <AccountDialog currency={defaultCurrency} onClose={() => setDialog(null)} onSaved={() => done('Bank account added. Now import a statement.')} />}
      {dialog === 'import' && account && <ImportDialog account={account} onClose={() => setDialog(null)} onDone={done} />}
      {dialog && typeof dialog === 'object' && account && <SplitDialog line={dialog} accountId={account.id} ledger={ledger} money={money} onClose={() => setDialog(null)} onSaved={() => done('Line booked')} />}
    </div>
  );
}

function Reconciled({ d, money }: { d: Difference; money: (n: number) => string }) {
  const gap = Math.round((d.bank - d.books) * 100) / 100;
  const why: Array<[string, number]> = [['Lines to review', d.toReview], ['Ignored lines', d.ignored], ['Only in the books', -d.onlyInBooks], ['Older entries added later', d.other]];
  return (
    <div className="bg-gray-50 border border-gray-200 rounded-xl px-5 py-3 text-sm text-gray-700">
      <span>Bank {money(d.bank)}, books {money(d.books)}. </span>
      {gap === 0 ? <strong className="text-green-700">They agree.</strong> : (
        <>
          <strong className="text-gray-900">Difference {money(gap)}</strong>
          <span className="text-gray-500"> ({why.filter(([, n]) => Math.round(n * 100)).map(([label, n]) => `${label.toLowerCase()} ${money(n)}`).join(', ')})</span>
        </>
      )}
    </div>
  );
}

function Decide({ line, ledger, names, busy, settle, onMore, onIgnore }: {
  line: Line; ledger: Account[]; names: Map<string, string>; busy: boolean; settle: (l: Line, parts: unknown[]) => Promise<void>; onMore: () => void; onIgnore: () => void;
}) {
  const [code, setCode] = useState(line.aiAccountCode ?? '');
  return (
    <div className="mt-2 space-y-2">
      {line.suggestions.map((s) => (
        <div key={s.id} className="flex flex-wrap items-center gap-2 text-xs">
          <button type="button" disabled={busy} className={s.sure ? 'text-xs px-3 py-1.5 rounded-lg bg-gray-900 text-white hover:bg-gray-700 disabled:opacity-50' : small}
            onClick={() => void settle(line, [s.type === 'entry' ? { type: 'entry', id: s.id } : { type: 'document', id: s.id, amount: Math.abs(s.amount) }])}>Match</button>
          <span className="text-gray-700">{s.label}</span><span className="text-gray-500">{s.reason}</span>
        </div>
      ))}
      <div className="flex flex-wrap items-center gap-2">
        <AccountSelect label={`Account for ${line.description}`} ledger={ledger} value={code} onChange={setCode} className="!py-1 !text-xs" />
        <button type="button" disabled={busy || !code} className={small} onClick={() => void settle(line, [{ type: 'account', code }])}>Book</button>
        {line.aiAccountCode && code === line.aiAccountCode && <span className="text-xs text-indigo-700 inline-flex items-center gap-1"><Sparkles size={12} /> AI suggests {names.get(code)}</span>}
        <span className="flex gap-3 ml-auto">
          <button type="button" className={link} onClick={onMore}>Find or split</button>
          <button type="button" className={link} disabled={busy} title="For transfers between your own accounts, or lines that do not belong in the books" onClick={onIgnore}>Ignore</button>
        </span>
      </div>
    </div>
  );
}

function Rules({ rules, ledger, names, busy, act }: { rules: Rule[]; ledger: Account[]; names: Map<string, string>; busy: boolean; act: (p: string, m: string, b: unknown, t: string | ((d: Record<string, unknown>) => string)) => Promise<void> }) {
  const [contains, setContains] = useState('');
  const [direction, setDirection] = useState('any');
  const [code, setCode] = useState('');
  return (
    <div className={card}>
      <form className="flex flex-wrap items-center gap-2 px-5 py-4 border-b border-gray-100 text-sm text-gray-700"
        onSubmit={(e) => { e.preventDefault(); void act('finance/bank/rules', 'POST', { contains, direction, accountCode: code }, (d) => { setContains(''); setCode(''); return `Rule added. ${String(d['booked'])} waiting line(s) booked.`; }); }}>
        <span>When a line contains</span>
        <input aria-label="Text in the description" required minLength={3} className={field} placeholder="for example ZOOM.US" value={contains} onChange={(e) => setContains(e.target.value)} />
        <select aria-label="Direction" className={field} value={direction} onChange={(e) => setDirection(e.target.value)}>
          <option value="any">in or out</option><option value="in">money in</option><option value="out">money out</option>
        </select>
        <span>book it to</span>
        <AccountSelect label="Account" ledger={ledger} value={code} onChange={setCode} />
        <button type="submit" disabled={busy || !code} className={primary}>Add rule</button>
      </form>
      {!rules.length && <p className="px-5 py-8 text-sm text-gray-500 text-center">No rules yet. A rule books matching lines on its own, now and at every import.</p>}
      <ul className="divide-y divide-gray-100">
        {rules.map((r) => (
          <li key={r.id} className="px-5 py-3 flex items-center gap-3 text-sm text-gray-700">
            <span className="flex-1"><span className="font-medium text-gray-900">{r.contains}</span>{r.direction !== 'any' && ` (money ${r.direction})`} goes to {names.get(r.accountCode) ?? r.accountCode}</span>
            <button type="button" aria-label={`Remove rule ${r.contains}`} disabled={busy} className="text-gray-500 hover:text-red-600" onClick={() => void act(`finance/bank/rules/${r.id}`, 'DELETE', undefined, 'Rule removed. Lines it booked stay booked.')}><Trash2 size={14} /></button>
          </li>
        ))}
      </ul>
    </div>
  );
}

// ── Dialogs ───────────────────────────────────────────────────

function Footer({ error, saving, label, onClose, disabled }: { error: string; saving: boolean; label: string; onClose: () => void; disabled?: boolean }) {
  return (
    <>
      {error && <p role="alert" className="text-sm text-red-600">{error}</p>}
      <div className="flex justify-end gap-2">
        <button type="button" className={secondary} onClick={onClose}>Cancel</button>
        <button type="submit" className={primary} disabled={saving || disabled}>{saving ? 'Working…' : label}</button>
      </div>
    </>
  );
}

function AccountDialog({ currency, onClose, onSaved }: { currency: string; onClose: () => void; onSaved: () => void }) {
  const [form, setForm] = useState({ name: '', currency, openingDay: `${new Date().getFullYear()}-01-01`, openingBalance: '' });
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement>) => setForm({ ...form, [k]: e.target.value });
  const save = async () => {
    setSaving(true);
    const r = await call('finance/bank', 'POST', { ...form, openingBalance: Number(form.openingBalance || 0) });
    setSaving(false);
    if (r.error !== undefined) setError(r.error); else onSaved();
  };
  return (
    <AccessibleModal open onClose={onClose} title="Add bank account">
      <form className="p-6 max-h-[85vh] overflow-y-auto space-y-4 text-sm text-gray-700" onSubmit={(e) => { e.preventDefault(); void save(); }}>
        <h2 className="text-lg font-semibold text-gray-900">Add bank account</h2>
        <label className="block">Name<input required className={`${field} w-full mt-1`} placeholder="Business checking" value={form.name} onChange={set('name')} /></label>
        <div className="grid grid-cols-2 gap-3">
          <label className="block">Currency<input required pattern="[A-Za-z]{3}" title="Three letters, for example USD" className={`${field} w-full mt-1 uppercase`} value={form.currency} onChange={set('currency')} /></label>
          <label className="block">Start on<input required type="date" className={`${field} w-full mt-1`} value={form.openingDay} onChange={set('openingDay')} /></label>
        </div>
        <label className="block">Balance at the start of that day<input type="number" step="0.01" className={`${field} w-full mt-1`} placeholder="0.00" value={form.openingBalance} onChange={set('openingBalance')} /></label>
        <p className="text-xs text-gray-500">Earlier lines are not imported. If your books show a different cash balance for that day, the difference is posted to Owner&apos;s equity.</p>
        <Footer error={error} saving={saving} label="Add account" onClose={onClose} />
      </form>
    </AccessibleModal>
  );
}

/** Older banks still export in Windows encoding. */
async function readText(file: File): Promise<string> {
  const bytes = await file.arrayBuffer();
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    const head = new Uint8Array(bytes.slice(0, 2));
    return new TextDecoder(head[0] === 0xff && head[1] === 0xfe ? 'utf-16le' : 'windows-1252').decode(bytes);
  }
}

function ImportDialog({ account, onClose, onDone }: { account: BankAccount; onClose: () => void; onDone: (text: string) => void }) {
  const [content, setContent] = useState('');
  const [preview, setPreview] = useState<Preview | null>(null);
  const [order, setOrder] = useState('');
  const [manual, setManual] = useState<{ day: string; description: string; amount: string; debit: string; credit: string }>({ day: '', description: '', amount: '', debit: '', credit: '' });
  const [askColumns, setAskColumns] = useState(false);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  const path = `finance/bank/${account.id}/import`;
  const columns = (): Columns | undefined => {
    if (!askColumns || !manual.day || !(manual.amount || (manual.debit && manual.credit))) return undefined;
    return {
      day: Number(manual.day), description: manual.description ? [Number(manual.description)] : [],
      ...(manual.amount ? { amount: Number(manual.amount) } : { debit: Number(manual.debit), credit: Number(manual.credit) }),
    };
  };
  const options = (dateOrder: string, cols?: Columns) => ({ ...(dateOrder ? { dateOrder } : {}), ...(cols ? { columns: cols } : {}) });

  const look = async (text: string, dateOrder: string, cols?: Columns) => {
    setSaving(true);
    setError('');
    const r = await call<Preview>(path, 'POST', { content: text, preview: true, ...options(dateOrder, cols) });
    setSaving(false);
    if (r.error !== undefined) { setPreview(null); setError(r.error); return; }
    setPreview(r.data);
    if (!r.data.count && r.data.header) setAskColumns(true);
  };
  const open = async (file: File | undefined) => {
    setPreview(null); setOrder(''); setAskColumns(false); setError('');
    if (!file) return;
    if (file.size > 10_000_000) { setError('This file is too large. Export a shorter period.'); return; }
    const text = await readText(file);
    setContent(text);
    if (text) await look(text, ''); else setError('This file is empty.');
  };
  const run = async () => {
    setSaving(true);
    const r = await call<{ added: number; alreadyHere: number; tooOld: number; skipped: number; byRules: number }>(path, 'POST', { content, ...options(order, columns()) });
    setSaving(false);
    if (r.error !== undefined) { setError(r.error); return; }
    const d = r.data;
    onDone([`${d.added} line(s) added`, d.alreadyHere && `${d.alreadyHere} were already here`, d.tooOld && `${d.tooOld} are older than the start day`, d.skipped && `${d.skipped} row(s) without a transaction skipped`, d.byRules && `${d.byRules} booked by rules`].filter(Boolean).join(', ') + '.');
  };
  const pick = (key: keyof typeof manual, label: string) => (
    <label className="block">{label}
      <select className={`${field} w-full mt-1`} value={manual[key]} onChange={(e) => setManual({ ...manual, [key]: e.target.value })}>
        <option value="">None</option>
        {(preview?.header ?? []).map((h, i) => <option key={i} value={i}>{h || `Column ${i + 1}`}</option>)}
      </select>
    </label>
  );

  return (
    <AccessibleModal open onClose={onClose} title={`Import into ${account.name}`}>
      <form className="p-6 max-h-[85vh] overflow-y-auto space-y-4 text-sm text-gray-700" onSubmit={(e) => { e.preventDefault(); void run(); }}>
        <h2 className="text-lg font-semibold text-gray-900">{`Import into ${account.name}`}</h2>
        <label className="block">Statement file (CSV, OFX, QFX or CAMT.053)
          <input type="file" accept=".csv,.txt,.tsv,.ofx,.qfx,.xml,.053" className="block mt-2 text-sm" onChange={(e) => void open(e.target.files?.[0])} />
        </label>
        {askColumns && preview?.header && (
          <fieldset className="border border-gray-200 rounded-lg p-3 space-y-3">
            <legend className="px-1 text-gray-900">Which column is which?</legend>
            <div className="grid grid-cols-2 gap-3">
              {pick('day', 'Date')}{pick('description', 'Description')}{pick('amount', 'Amount')}<span />
              {!manual.amount && <>{pick('debit', 'Or money out')}{pick('credit', 'and money in')}</>}
            </div>
            <button type="button" className={small} disabled={saving || !columns()} onClick={() => void look(content, order, columns())}>Show the lines</button>
          </fieldset>
        )}
        {(preview?.ambiguousDates || order) && (
          <label className="block">Dates like 03/04 can be read two ways
            <select required className={`${field} w-full mt-1`} value={order} onChange={(e) => { setOrder(e.target.value); void look(content, e.target.value, columns()); }}>
              <option value="">Choose</option><option value="dmy">Day first (3 April)</option><option value="mdy">Month first (March 4)</option>
            </select>
          </label>
        )}
        {preview && preview.count > 0 && (
          <div className="border border-gray-200 rounded-lg overflow-hidden">
            <p className="px-3 py-2 text-xs text-gray-500 bg-gray-50">{preview.count} line(s) found{preview.tooOld ? `, ${preview.tooOld} before ${account.openingDay} will be left out` : ''}. The first ones:</p>
            <table className="w-full text-xs"><tbody>
              {preview.sample.map((l, i) => (
                <tr key={i} className="border-t border-gray-100">
                  <td className="px-3 py-1.5 whitespace-nowrap tabular-nums">{l.day}</td><td className="px-3 py-1.5 text-gray-900">{l.description.slice(0, 60)}</td>
                  <td className="px-3 py-1.5 text-right tabular-nums whitespace-nowrap">{formatCurrency(l.amount, account.currency)}</td>
                </tr>
              ))}
            </tbody></table>
          </div>
        )}
        {preview && preview.count > 0 && !askColumns && preview.header && <button type="button" className={link} onClick={() => setAskColumns(true)}>These columns are wrong</button>}
        <Footer error={error} saving={saving} label="Import" onClose={onClose} disabled={!preview?.count || (preview.ambiguousDates && !order)} />
      </form>
    </AccessibleModal>
  );
}

interface Doc { id: string; label: string; amount: number; day: string }
interface Part { key: number; kind: 'document' | 'account'; id: string; amount: string }

function SplitDialog({ line, accountId, ledger, money, onClose, onSaved }: { line: Line; accountId: string; ledger: Account[]; money: (n: number) => string; onClose: () => void; onSaved: () => void }) {
  const [docs, setDocs] = useState<Doc[] | null>(null);
  const [parts, setParts] = useState<Part[]>([{ key: 0, kind: 'document', id: '', amount: '' }]);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  useEffect(() => { void call<Doc[]>(`finance/bank/${accountId}/documents`).then((r) => setDocs(r.data ?? [])); }, [accountId]);

  const byId = new Map((docs ?? []).map((d) => [d.id, d]));
  const signed = (p: Part) => (p.kind === 'document' && (byId.get(p.id)?.amount ?? 0) < 0 ? -1 : 1) * Number(p.amount || 0);
  const left = Math.round((line.amount - parts.reduce((n, p) => n + signed(p), 0)) * 100) / 100;
  const change = (key: number, next: Partial<Part>) => setParts((all) => all.map((p) => (p.key === key ? { ...p, ...next } : p)));
  const add = (kind: Part['kind']) => setParts((all) => [...all, { key: Math.max(...all.map((p) => p.key), 0) + 1, kind, id: '', amount: kind === 'account' && left ? String(left) : '' }]);
  const used = parts.filter((p) => p.id && Number(p.amount));

  const save = async () => {
    setSaving(true);
    const r = await call(`finance/bank/lines/${line.id}/settle`, 'POST', {
      with: used.map((p) => (p.kind === 'document' ? { type: 'document', id: p.id, amount: Number(p.amount) } : { type: 'account', code: p.id, amount: Number(p.amount) })),
    });
    setSaving(false);
    if (r.error !== undefined) setError(r.error); else onSaved();
  };

  return (
    <AccessibleModal open onClose={onClose} title="Find or split">
      <form className="p-6 max-h-[85vh] overflow-y-auto space-y-4 text-sm text-gray-700" onSubmit={(e) => { e.preventDefault(); void save(); }}>
        <h2 className="text-lg font-semibold text-gray-900">Find or split</h2>
        <p><span className="text-gray-900 font-medium">{money(line.amount)}</span> on {line.day}: {line.description}</p>
        {parts.map((p) => (
          <div key={p.key} className="flex gap-2">
            {p.kind === 'document' ? (
              <select aria-label="Invoice, bill or expense" className={`${field} flex-1 min-w-0`} value={p.id}
                onChange={(e) => { const d = byId.get(e.target.value); change(p.key, { id: e.target.value, amount: d ? String(Math.min(Math.abs(d.amount), Math.abs(left + signed(p)) || Math.abs(d.amount))) : '' }); }}>
                <option value="">{docs ? (docs.length ? 'Choose an invoice, bill or expense' : 'Nothing is open') : 'Loading…'}</option>
                {(docs ?? []).map((d) => <option key={d.id} value={d.id}>{d.label} ({money(Math.abs(d.amount))}{d.amount < 0 ? ' to pay' : ''})</option>)}
              </select>
            ) : <AccountSelect label="Account" ledger={ledger} value={p.id} onChange={(id) => change(p.key, { id })} className="flex-1 min-w-0" />}
            <input aria-label="Amount" type="number" step="0.01" min={p.kind === 'document' ? '0.01' : undefined} className={`${field} w-28 text-right`} value={p.amount} onChange={(e) => change(p.key, { amount: e.target.value })} />
            <button type="button" aria-label="Remove part" className="text-gray-500 hover:text-red-600" onClick={() => setParts((all) => all.filter((x) => x.key !== p.key))}><Trash2 size={14} /></button>
          </div>
        ))}
        <div className="flex items-center gap-4">
          <button type="button" className={link} onClick={() => add('document')}>Add a document</button>
          <button type="button" className={link} onClick={() => add('account')}>Add an account</button>
          <span className={`ml-auto ${left ? 'text-red-600' : 'text-green-700'}`}>{left ? `${money(left)} left` : 'Adds up'}</span>
        </div>
        <p className="text-xs text-gray-500">On an account, money out is negative. A fee taken from a payout is the invoice amount plus a negative line for the fee.</p>
        <Footer error={error} saving={saving} label="Book" onClose={onClose} disabled={left !== 0 || !used.length} />
      </form>
    </AccessibleModal>
  );
}
