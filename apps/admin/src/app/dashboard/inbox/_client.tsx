'use client';

import { useState } from 'react';
import { Hash, Mail, MessageCircle, Send, MessageSquare, Inbox } from 'lucide-react';

import Link from 'next/link';
import { LocalTime } from '@/components/local-time';
import type { Ticket } from '../support/page';

const CHANNEL_CONFIG: Record<
  string,
  {
    icon: React.ComponentType<{ size?: number; className?: string }>;
    color: string;
    badge: string;
    label: string;
  }
> = {
  slack: {
    icon: Hash,
    color: 'text-indigo-500',
    badge: 'bg-indigo-100 text-indigo-700',
    label: 'Slack',
  },
  email: { icon: Mail, color: 'text-blue-500', badge: 'bg-blue-100 text-blue-700', label: 'Email' },
  whatsapp: {
    icon: MessageCircle,
    color: 'text-green-500',
    badge: 'bg-green-100 text-green-700',
    label: 'WhatsApp',
  },
  telegram: {
    icon: Send,
    color: 'text-sky-500',
    badge: 'bg-sky-100 text-sky-700',
    label: 'Telegram',
  },
};

const OTHER_CHANNEL = {
  icon: MessageSquare,
  color: 'text-gray-500',
  badge: 'bg-gray-100 text-gray-600',
  label: 'Other',
};

function channelOf(t: Ticket) {
  return CHANNEL_CONFIG[(t.data.channel ?? '').toLowerCase()] ?? OTHER_CHANNEL;
}

function senderOf(t: Ticket): string {
  return t.data.contactName ?? t.data.contactEmail ?? 'Unknown sender';
}

function relativeTime(iso: string): string {
  const diffMs = Date.now() - new Date(iso).getTime();
  const diffSec = Math.floor(diffMs / 1000);
  if (diffSec < 60) return `${diffSec}s ago`;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  return `${Math.floor(diffHr / 24)}d ago`;
}

function truncate(str: string, max: number): string {
  return str.length <= max ? str : str.slice(0, max) + '…';
}

// ─── Conversation Detail ──────────────────────────────────────────────────────
function ConversationDetail({ ticket }: { ticket: Ticket }) {
  const cfg = channelOf(ticket);
  const Icon = cfg.icon;

  return (
    <div className="flex flex-col h-full overflow-y-auto">
      {/* Header */}
      <div className="px-6 py-4 border-b border-gray-200 bg-white flex items-center gap-3 flex-shrink-0">
        <div className="p-2 rounded-lg bg-gray-50">
          <Icon size={16} className={cfg.color} />
        </div>
        <div className="min-w-0">
          <p className="text-sm font-medium text-gray-900 truncate">{ticket.data.subject}</p>
          <p className="text-xs text-gray-500">
            {senderOf(ticket)}, {cfg.label}
          </p>
        </div>
        <Link
          href={`/dashboard/support/tickets/${ticket.id}`}
          className="ml-auto flex-shrink-0 text-xs text-gray-600 border border-gray-200 rounded-lg px-3 py-1.5 hover:bg-gray-50 transition-colors"
        >
          Open ticket to reply
        </Link>
      </div>

      <div className="flex-1 px-6 py-5 space-y-3 overflow-y-auto">
        {ticket.data.messages?.map((m, i) => (
          <div
            key={`${m.at}-${i}`}
            className={`w-fit max-w-[85%] rounded-xl px-4 py-2.5 ${m.from === 'team' ? 'ml-auto bg-gray-900 text-white' : 'bg-white border border-gray-200 text-gray-800'}`}
          >
            <p className="text-sm whitespace-pre-wrap break-words">{m.text}</p>
            <p className="text-xs mt-1 opacity-60">
              {m.from === 'team' ? 'Your team' : (m.name ?? senderOf(ticket))}, <LocalTime value={m.at} />
            </p>
          </div>
        ))}
      </div>
    </div>
  );
}

// ─── Main Client ──────────────────────────────────────────────────────────────
const FILTER_TABS = ['all', 'slack', 'email', 'whatsapp', 'telegram'];

export function InboxClient({
  conversations,
  loadError,
}: {
  conversations: Ticket[];
  loadError: string | null;
}) {
  const [selected, setSelected] = useState<Ticket | null>(null);
  const [channelFilter, setChannelFilter] = useState('all');
  const [search, setSearch] = useState('');

  const filtered = conversations.filter((t) => {
    if (channelFilter !== 'all' && (t.data.channel ?? '').toLowerCase() !== channelFilter) return false;
    if (search) {
      const q = search.toLowerCase();
      const text = [senderOf(t), t.data.contactEmail, t.data.subject, ...(t.data.messages ?? []).map((m) => m.text)];
      if (!text.some((v) => v?.toLowerCase().includes(q))) return false;
    }
    return true;
  });

  return (
    <div className="flex h-full" style={{ height: 'calc(100vh - 56px)' }}>
      {/* Left panel */}
      <div className="w-[300px] border-r border-gray-200 bg-white flex flex-col flex-shrink-0">
        {/* Header */}
        <div className="px-4 py-4 border-b border-gray-100">
          <div className="flex items-center justify-between mb-3">
            <h1 className="font-semibold text-gray-900 flex items-center gap-1.5">
              <Inbox size={16} className="text-gray-500" />
              Inbox
            </h1>
            <span className="bg-gray-900 text-white text-xs rounded-full px-2 py-0.5 min-w-[20px] text-center">
              {filtered.length}
            </span>
          </div>
          <input
            type="search"
            placeholder="Search…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="w-full text-xs border border-gray-200 rounded-lg px-3 py-1.5 outline-none focus:ring-2 focus:ring-gray-900"
          />
        </div>

        {/* Filter tabs */}
        <div className="flex gap-1 px-3 py-2 border-b border-gray-100 overflow-x-auto scrollbar-none">
          {FILTER_TABS.map((tab) => {
            const isActive = channelFilter === tab;
            const label = tab === 'all' ? 'All' : CHANNEL_CONFIG[tab]?.label;
            return (
              <button
                key={tab}
                onClick={() => setChannelFilter(tab)}
                className={`text-xs px-2.5 py-1 rounded-full whitespace-nowrap transition-colors flex-shrink-0 ${
                  isActive ? 'bg-gray-900 text-white' : 'text-gray-500 hover:bg-gray-100'
                }`}
              >
                {label}
              </button>
            );
          })}
        </div>

        {/* List */}
        <div className="flex-1 overflow-y-auto">
          {loadError ? (
            <p role="alert" className="m-4 text-xs text-red-600">
              Could not load messages: {loadError}
            </p>
          ) : filtered.length === 0 ? (
            <div className="flex flex-col items-center justify-center h-full text-center px-6 py-12">
              <MessageSquare size={28} className="text-gray-300 mb-2" />
              <p className="text-xs text-gray-400">No messages yet.</p>
            </div>
          ) : (
            filtered.map((ticket) => {
              const cfg = channelOf(ticket);
              const Icon = cfg.icon;
              const last = ticket.data.messages?.at(-1);
              const isSelected = selected?.id === ticket.id;

              return (
                <button
                  key={ticket.id}
                  onClick={() => setSelected(isSelected ? null : ticket)}
                  className={`w-full text-left px-4 py-3 border-b border-gray-50 transition-colors ${
                    isSelected ? 'bg-indigo-50 border-l-2 border-l-indigo-500' : 'hover:bg-gray-50'
                  }`}
                >
                  <div className="flex items-center gap-2 mb-1">
                    <Icon size={12} className={cfg.color + ' flex-shrink-0'} />
                    <span className="text-xs font-medium text-gray-700 truncate flex-1">
                      {truncate(senderOf(ticket), 28)}
                    </span>
                    <span className="text-xs text-gray-400 flex-shrink-0">
                      {last ? relativeTime(last.at) : ''}
                    </span>
                  </div>
                  <p className="text-xs text-gray-500 line-clamp-2 leading-relaxed">{truncate(last?.text ?? '', 70)}</p>
                  <span
                    className={`inline-flex items-center mt-1.5 px-1.5 py-0.5 rounded text-[10px] font-medium ${cfg.badge}`}
                  >
                    {cfg.label}
                  </span>
                </button>
              );
            })
          )}
        </div>
      </div>

      {/* Right panel */}
      <div className="flex-1 bg-gray-50 overflow-hidden">
        {selected ? (
          <ConversationDetail ticket={selected} />
        ) : (
          <div className="flex flex-col items-center justify-center h-full text-center px-6">
            <MessageSquare size={40} className="text-gray-200 mb-3" />
            <p className="text-sm font-medium text-gray-400">Select a conversation</p>
            <p className="text-xs text-gray-300 mt-1">
              Click any message in the list to view the thread
            </p>
          </div>
        )}
      </div>
    </div>
  );
}
