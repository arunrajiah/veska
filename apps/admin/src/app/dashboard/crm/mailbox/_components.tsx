'use client';

import { useCallback, useEffect, useState, useTransition } from 'react';
import { Mail, RefreshCw, Trash2 } from 'lucide-react';
import { AccountSignIn } from '@/components/account-sign-in';
import { apiRequest } from '@/lib/api-client';

interface Box { id: string; email: string; active: boolean; lastSyncAt: string | null; lastError: string | null; synced: number; signedIn: boolean }
interface Provider { label: string; help: string }

const INPUT = 'mt-1 w-full rounded border border-gray-300 px-2 py-1.5 text-sm';

export function Mailbox() {
  const [boxes, setBoxes] = useState<Box[] | null>(null);
  const [providers, setProviders] = useState<Record<string, Provider>>({});
  const [provider, setProvider] = useState('gmail');
  const [form, setForm] = useState({ email: '', displayName: '', password: '', username: '', imapHost: '', imapPort: '993', smtpHost: '', smtpPort: '465' });
  const [message, setMessage] = useState<{ text: string; error?: boolean } | null>(null);
  const [pending, start] = useTransition();

  const load = useCallback(async () => {
    try {
      const [b, p] = await Promise.all([apiRequest('/crm-mailbox', { cache: 'no-store' }), apiRequest('/crm-mailbox/providers')]);
      if (!b.ok || !p.ok) throw new Error();
      setBoxes((await b.json()) as Box[]);
      setProviders((await p.json()) as Record<string, Provider>);
    } catch {
      setBoxes([]);
      setMessage({ text: 'Could not load your mailboxes', error: true });
    }
  }, []);
  useEffect(() => { void load(); }, [load]);

  const call = (path: string, init: RequestInit, done: (r: Record<string, unknown>) => string) =>
    start(async () => {
      setMessage(null);
      const r = await apiRequest(path, init).catch(() => null);
      const body = ((await r?.json().catch(() => ({}))) ?? {}) as Record<string, unknown>;
      setMessage(r?.ok ? { text: done(body) } : { text: String(body['error'] ?? 'Request failed'), error: true });
      await load();
    });

  const field = (key: keyof typeof form, label: string, type = 'text', placeholder = '') => (
    <label className="text-sm text-gray-600">{label}
      <input type={type} value={form[key]} placeholder={placeholder} autoComplete={type === 'password' ? 'new-password' : 'off'} onChange={(e) => setForm({ ...form, [key]: e.target.value })} className={INPUT} />
    </label>
  );

  const connect = () =>
    call('/crm-mailbox', {
      method: 'POST',
      body: JSON.stringify({ provider, ...form, imapPort: Number(form.imapPort), smtpPort: Number(form.smtpPort) }),
    }, () => {
      setForm({ ...form, email: '', password: '', username: '' });
      return 'Mailbox connected. The last 30 days are being read now.';
    });

  return (
    <div className="space-y-6">
      <header>
        <h1 className="flex items-center gap-2 text-2xl font-bold text-gray-900"><Mail className="h-6 w-6 text-indigo-600" />Mailbox</h1>
        <p className="text-sm text-gray-500">Connect your email so messages with your contacts appear on their timeline, and emails you send from Veska come from your own address. Mail with anyone who is not a CRM contact is not saved.</p>
      </header>
      {message && <p role={message.error ? 'alert' : 'status'} className={`rounded-md px-3 py-2 text-sm ${message.error ? 'bg-red-50 text-red-700' : 'bg-indigo-50 text-indigo-700'}`}>{message.text}</p>}

      <section className="rounded-xl border border-gray-200 bg-white p-5">
        <h2 className="mb-3 text-sm font-semibold text-gray-900">Your mailboxes</h2>
        {boxes === null ? <p className="text-sm text-gray-500">Loading...</p> : !boxes.length ? <p className="text-sm text-gray-500">No mailbox connected yet.</p> : (
          <ul className="divide-y divide-gray-100">
            {boxes.map((b) => (
              <li key={b.id} className="flex flex-wrap items-center justify-between gap-3 py-3 text-sm">
                <div className="min-w-0">
                  <p className="truncate font-medium text-gray-900">{b.email}{!b.active && <span className="ml-2 text-xs text-gray-500">paused</span>}</p>
                  <p className="text-xs text-gray-500">{b.lastSyncAt ? `Last synced ${new Date(b.lastSyncAt).toLocaleString()}` : 'Not synced yet'} · {b.synced} message(s) logged</p>
                  {b.lastError && <p className="text-xs text-red-600">{b.lastError}</p>}
                </div>
                <span className="flex gap-1">
                  <button disabled={pending || !b.active} onClick={() => call(`/crm-mailbox/${b.id}/sync`, { method: 'POST' }, (r) => `${String(r['logged'])} new message(s) logged`)} className="flex items-center gap-1 rounded border border-gray-200 px-2 py-1 text-xs hover:bg-gray-50 disabled:opacity-50"><RefreshCw className="h-3 w-3" />Sync now</button>
                  <button disabled={pending} onClick={() => call(`/crm-mailbox/${b.id}`, { method: 'PATCH', body: JSON.stringify({ active: !b.active }) }, () => (b.active ? 'Syncing paused' : 'Syncing resumed'))} className="rounded border border-gray-200 px-2 py-1 text-xs hover:bg-gray-50">{b.active ? 'Pause' : 'Resume'}</button>
                  <button disabled={pending} aria-label={`Disconnect ${b.email}`} onClick={() => { if (window.confirm(`Disconnect ${b.email}? Messages already on timelines are kept.`)) call(`/crm-mailbox/${b.id}`, { method: 'DELETE' }, () => 'Mailbox disconnected'); }} className="rounded p-1 text-red-600 hover:bg-red-50"><Trash2 className="h-4 w-4" /></button>
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="space-y-3 rounded-xl border border-gray-200 bg-white p-5">
        <h2 className="text-sm font-semibold text-gray-900">Connect Gmail, Outlook or Microsoft 365</h2>
        <AccountSignIn mail />
      </section>

      <form onSubmit={(e) => { e.preventDefault(); connect(); }} className="space-y-3 rounded-xl border border-gray-200 bg-white p-5">
        <h2 className="text-sm font-semibold text-gray-900">Or connect with an app password</h2>
        <label className="block text-sm text-gray-600">Provider
          <select value={provider} onChange={(e) => setProvider(e.target.value)} className={INPUT}>
            {Object.entries(providers).map(([k, p]) => <option key={k} value={k}>{p.label}</option>)}
            <option value="custom">Other (IMAP and SMTP)</option>
          </select>
        </label>
        {providers[provider] && <p className="text-xs text-gray-500">{providers[provider].help}</p>}
        <div className="grid gap-3 sm:grid-cols-2">
          {field('email', 'Email address', 'email')}
          {field('displayName', 'Your name, as customers see it')}
          {field('password', provider === 'custom' ? 'Password' : 'App password', 'password')}
          {provider === 'custom' && <>
            {field('username', 'Username, if different from the email')}
            {field('imapHost', 'IMAP host', 'text', 'imap.example.com')}
            {field('imapPort', 'IMAP port', 'number')}
            {field('smtpHost', 'SMTP host', 'text', 'smtp.example.com')}
            {field('smtpPort', 'SMTP port', 'number')}
          </>}
        </div>
        <button type="submit" disabled={pending || !form.email || !form.password} className="rounded-md bg-indigo-600 px-3 py-2 text-sm font-medium text-white disabled:opacity-50">{pending ? 'Checking...' : 'Connect'}</button>
        <p className="text-xs text-gray-500">The password is stored encrypted. Outlook.com and Microsoft 365 do not allow passwords for mail apps, so use the sign-in above for them.</p>
      </form>
    </div>
  );
}
