'use client';

import { useState } from 'react';
import { CheckCircle, Copy, Hash, Link2, Mail, MessageCircle, Send } from 'lucide-react';
import { apiRequest } from '@/lib/api-client';

export interface Connection {
  id: string;
  channelName: string;
  enabled: boolean;
  metadata: { account?: string } | null;
  webhookUrl: string | null;
  needsReconnect: boolean;
}
export interface ChannelLink {
  id: string;
  channelName: string;
  senderId: string;
  createdAt: string;
}

interface Field {
  name: string;
  label: string;
  placeholder: string;
  secret?: boolean;
  optional?: boolean;
}
interface ChannelInfo {
  id: string;
  label: string;
  Icon: React.ComponentType<{ size?: number; className?: string }>;
  about: string;
  fields: Field[];
  steps: string[];
  needsPaste: boolean;
}

const CHANNELS: ChannelInfo[] = [
  {
    id: 'slack',
    label: 'Slack',
    Icon: Hash,
    about: 'Your team talks to the assistant in a direct message.',
    fields: [
      { name: 'botToken', label: 'Bot token', placeholder: 'xoxb-...', secret: true },
      { name: 'signingSecret', label: 'Signing secret', placeholder: 'From Basic Information', secret: true },
      { name: 'appToken', label: 'App token (only without a public address)', placeholder: 'xapp-...', secret: true, optional: true },
    ],
    steps: [
      'Create an app at api.slack.com/apps and give its bot the scopes chat:write and im:history.',
      'Install it to your workspace, then enter the bot token and signing secret here.',
      'Under Event Subscriptions, paste the address below and subscribe to the bot event message.im.',
      'No public address? Turn on Socket Mode in Slack and enter the app token instead.',
    ],
    needsPaste: true,
  },
  {
    id: 'whatsapp',
    label: 'WhatsApp',
    Icon: MessageCircle,
    about: 'Customers reach your support desk, and linked staff reach the assistant. Uses Twilio.',
    fields: [
      { name: 'accountSid', label: 'Account SID', placeholder: 'AC...' },
      { name: 'authToken', label: 'Auth token', placeholder: 'From the Twilio console', secret: true },
      { name: 'fromNumber', label: 'WhatsApp number', placeholder: '+14155238886' },
    ],
    steps: ['In Twilio, open your WhatsApp sender.', 'Paste the address below as "When a message comes in", with method POST.'],
    needsPaste: true,
  },
  {
    id: 'telegram',
    label: 'Telegram',
    Icon: Send,
    about: 'Customers reach your support desk, and linked staff reach the assistant.',
    fields: [{ name: 'botToken', label: 'Bot token', placeholder: '123456:ABC...', secret: true }],
    steps: ['Create a bot with @BotFather and enter its token. Veska registers the address with Telegram for you.'],
    needsPaste: false,
  },
  {
    id: 'email',
    label: 'Email',
    Icon: Mail,
    about: 'Emails to your support address become tickets. Replies use your SMTP settings.',
    fields: [],
    steps: ['Point the inbound webhook of your mail provider (for example Postmark) at the address below.', 'Keep this address private: anyone who has it can open tickets.'],
    needsPaste: true,
  },
];

async function errorOf(res: Response): Promise<string> {
  const body = (await res.json().catch(() => ({}))) as { error?: unknown };
  return typeof body.error === 'string' ? body.error : 'Something went wrong. Please try again.';
}

function CopyRow({ value }: { value: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="flex items-center gap-2 bg-gray-50 border border-gray-200 rounded-lg px-3 py-2">
      <code className="text-xs text-gray-700 flex-1 truncate">{value}</code>
      <button
        type="button"
        title="Copy"
        onClick={() => void navigator.clipboard.writeText(value).then(() => setCopied(true))}
        className="text-gray-400 hover:text-gray-700 text-xs flex items-center gap-1"
      >
        <Copy size={13} />
        {copied ? 'Copied' : ''}
      </button>
    </div>
  );
}

function ChannelPanel({
  info,
  connection,
  onChange,
}: {
  info: ChannelInfo;
  connection: Connection | undefined;
  onChange: () => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const [values, setValues] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const live = connection && !connection.needsReconnect;

  async function run(action: () => Promise<Response>, done: (body: Record<string, unknown>) => void) {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await action();
      if (!res.ok) return setError(await errorOf(res));
      done((await res.json()) as Record<string, unknown>);
      await onChange();
    } catch {
      setError('The server could not be reached.');
    } finally {
      setBusy(false);
    }
  }

  const connect = () =>
    run(
      () => apiRequest(`channels/${info.id}`, { method: 'PUT', body: JSON.stringify({ credentials: values }) }),
      (body) => {
        setValues({});
        setOpen(false);
        setNotice((body['warning'] as string | null) ?? 'Connected.');
      },
    );
  const check = () =>
    run(
      () => apiRequest(`channels/${info.id}/health`),
      (body) => (body['healthy'] ? setNotice('The connection works.') : setError(String(body['error'] ?? 'The connection does not work.'))),
    );
  const disconnect = () => {
    if (!confirm(`Disconnect ${info.label}? Messages will stop arriving.`)) return;
    void run(() => apiRequest(`channels/${info.id}`, { method: 'DELETE' }), () => setNotice('Disconnected.'));
  };

  return (
    <div className="bg-white border border-gray-200 rounded-xl p-6 space-y-4">
      <div className="flex items-start justify-between gap-4">
        <div className="flex items-center gap-3">
          <div className="w-9 h-9 bg-gray-100 rounded-lg flex items-center justify-center flex-shrink-0">
            <info.Icon size={16} className="text-gray-600" />
          </div>
          <div>
            <p className="font-medium text-gray-900">{info.label}</p>
            <p className="text-xs text-gray-500 mt-0.5">{info.about}</p>
          </div>
        </div>
        {live ? (
          <span className="flex items-center gap-1.5 text-xs font-medium text-green-700 whitespace-nowrap">
            <CheckCircle size={15} /> {connection.metadata?.account ?? 'Connected'}
          </span>
        ) : (
          <span className="text-xs text-gray-400 whitespace-nowrap">{connection ? 'Needs reconnecting' : 'Not connected'}</span>
        )}
      </div>

      {live && info.needsPaste && connection.webhookUrl && (
        <div>
          <p className="text-xs font-medium text-gray-700 mb-1">Address for incoming messages</p>
          <CopyRow value={connection.webhookUrl} />
        </div>
      )}

      {open && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void connect();
          }}
          className="space-y-3"
        >
          {info.fields.map((f) => (
            <label key={f.name} className="block text-xs font-medium text-gray-700">
              {f.label}
              <input
                type={f.secret ? 'password' : 'text'}
                autoComplete="off"
                required={!f.optional}
                value={values[f.name] ?? ''}
                onChange={(e) => setValues((v) => ({ ...v, [f.name]: e.target.value }))}
                placeholder={f.placeholder}
                className="mt-1 w-full border border-gray-200 rounded-lg px-3 py-2 text-sm font-normal outline-none focus:ring-2 focus:ring-gray-900"
              />
            </label>
          ))}
          <button
            type="submit"
            disabled={busy}
            className="bg-gray-900 text-white text-sm px-4 py-2 rounded-lg hover:bg-gray-700 disabled:opacity-50"
          >
            {busy ? 'Checking...' : 'Save and connect'}
          </button>
        </form>
      )}

      {error && <p role="alert" className="text-xs text-red-700 bg-red-50 border border-red-100 rounded-lg px-3 py-2">{error}</p>}
      {notice && <p className="text-xs text-gray-700 bg-gray-50 border border-gray-200 rounded-lg px-3 py-2">{notice}</p>}

      <div className="flex items-center gap-4 text-xs">
        <button
          type="button"
          disabled={busy}
          onClick={() => (info.fields.length ? setOpen(!open) : void connect())}
          className="text-indigo-600 hover:text-indigo-800 font-medium disabled:opacity-50"
        >
          {open ? 'Cancel' : live ? 'Change details' : 'Connect'}
        </button>
        {live && info.fields.length > 0 && (
          <button type="button" disabled={busy} onClick={() => void check()} className="text-gray-600 hover:text-gray-900">
            Test
          </button>
        )}
        {connection && (
          <button type="button" disabled={busy} onClick={disconnect} className="text-red-600 hover:text-red-800">
            Disconnect
          </button>
        )}
      </div>

      <details>
        <summary className="text-xs text-gray-500 cursor-pointer hover:text-gray-800 select-none">How to set it up</summary>
        <ol className="mt-3 space-y-1.5 list-decimal list-inside">
          {info.steps.map((step) => (
            <li key={step} className="text-xs text-gray-600 leading-relaxed">
              {step}
            </li>
          ))}
        </ol>
      </details>
    </div>
  );
}

function MyAccounts({ initialLinks }: { initialLinks: ChannelLink[] }) {
  const [links, setLinks] = useState(initialLinks);
  const [code, setCode] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function newCode() {
    setError(null);
    const res = await apiRequest('channels/links/code', { method: 'POST' });
    if (!res.ok) return setError(await errorOf(res));
    setCode(((await res.json()) as { code: string }).code);
  }
  async function unlink(id: string) {
    const res = await apiRequest(`channels/links/${id}`, { method: 'DELETE' });
    if (!res.ok) return setError(await errorOf(res));
    setLinks((all) => all.filter((l) => l.id !== id));
  }

  return (
    <div className="bg-white border border-gray-200 rounded-xl p-6 space-y-4 mb-6">
      <div className="flex items-start justify-between gap-4">
        <div>
          <p className="font-medium text-gray-900 flex items-center gap-2">
            <Link2 size={15} className="text-gray-500" /> My chat accounts
          </p>
          <p className="text-xs text-gray-500 mt-1">
            Link your Slack, WhatsApp or Telegram account to use the assistant from there. It can do only what you can do here.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void newCode()}
          className="bg-gray-900 text-white text-sm px-4 py-2 rounded-lg hover:bg-gray-700 whitespace-nowrap"
        >
          Link my account
        </button>
      </div>
      {code && (
        <p className="text-sm text-gray-800 bg-gray-50 border border-gray-200 rounded-lg px-4 py-3">
          Send <code className="font-mono font-semibold text-base tracking-wider">{code}</code> to the bot in a direct message within 15 minutes.
        </p>
      )}
      {error && <p role="alert" className="text-xs text-red-700">{error}</p>}
      {links.map((l) => (
        <div key={l.id} className="flex items-center justify-between text-sm border-t border-gray-100 pt-3">
          <span className="text-gray-700 capitalize">
            {l.channelName} <span className="text-gray-400 normal-case font-mono text-xs">{l.senderId}</span>
          </span>
          <button type="button" onClick={() => void unlink(l.id)} className="text-xs text-red-600 hover:text-red-800">
            Unlink
          </button>
        </div>
      ))}
    </div>
  );
}

export function ConnectChannels({ initialConnections, initialLinks }: { initialConnections: Connection[]; initialLinks: ChannelLink[] }) {
  const [connections, setConnections] = useState(initialConnections);
  async function reload() {
    const res = await apiRequest('channels');
    if (res.ok) setConnections((await res.json()) as Connection[]);
  }
  return (
    <div className="px-8 py-8 max-w-3xl">
      <h1 className="text-2xl font-semibold text-gray-900 mb-2">Chat channels</h1>
      <p className="text-sm text-gray-500 mb-8">
        Work with Veska from the chat apps you already use. Messages from customers become support tickets.
      </p>
      <MyAccounts initialLinks={initialLinks} />
      <div className="space-y-6">
        {CHANNELS.map((info) => (
          <ChannelPanel key={info.id} info={info} connection={connections.find((c) => c.channelName === info.id)} onChange={reload} />
        ))}
      </div>
    </div>
  );
}
