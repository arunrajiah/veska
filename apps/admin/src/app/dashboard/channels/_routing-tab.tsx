'use client';

import { apiFetch } from '@/lib/api-client';
import { useState } from 'react';
import { Trash2, GitBranch } from 'lucide-react';
import type { NotifChannel, NotifRoute } from './page.js';
import { errorText } from '../settings/_errors';

/** The events the server sends to channels. */
const EVENTS: Record<string, string> = {
  'workflow.approval': 'Workflow is waiting for approval',
  'workflow.notification': 'Workflow sends a notification',
  'crm.hot_lead': 'Lead becomes hot',
  'crm.daily_digest': 'Daily pipeline digest',
  '*': 'All events',
};

const CHANNEL_TYPE_LABELS: Record<string, string> = {
  slack: 'Slack',
  email: 'Email',
  whatsapp: 'WhatsApp',
  telegram: 'Telegram',
  webhook: 'Webhook',
};

interface Props {
  channels: NotifChannel[];
  routes: NotifRoute[];
  onRoutesChange: (routes: NotifRoute[]) => void;
}

export function RoutingTab({ channels, routes, onRoutesChange }: Props) {
  const [newEvent, setNewEvent] = useState('');
  const [newChannelId, setNewChannelId] = useState('');
  const [adding, setAdding] = useState(false);
  const [addError, setAddError] = useState('');
  const [deletingId, setDeletingId] = useState<string | null>(null);

  async function handleAddRoute(e: React.FormEvent) {
    e.preventDefault();
    if (!newEvent || !newChannelId) {
      setAddError('Please select both an event and a channel.');
      return;
    }
    setAdding(true);
    setAddError('');

    try {
      const route = await apiFetch<{ id: string; event: string; channelId: string }>('/notification-channels/routes', {
        method: 'POST',
        body: JSON.stringify({ event: newEvent, channelId: newChannelId }),
      });
      const channel = channels.find((ch) => ch.id === route.channelId);
      onRoutesChange([
        { ...route, channelName: channel?.name ?? '', channelType: channel?.type ?? '' },
        ...routes.filter((r) => r.id !== route.id),
      ]);
      setNewEvent('');
      setNewChannelId('');
    } catch (err) {
      setAddError(errorText(err));
    } finally {
      setAdding(false);
    }
  }

  async function handleDeleteRoute(id: string) {
    setDeletingId(id);
    setAddError('');
    try {
      await apiFetch(`/notification-channels/routes/${id}`, {
        method: 'DELETE',
      });
      onRoutesChange(routes.filter((r) => r.id !== id));
    } catch (err) {
      setAddError(errorText(err));
    } finally {
      setDeletingId(null);
    }
  }

  const selectClass =
    'border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-gray-900 bg-white';

  return (
    <div className="space-y-6">
      {/* Routing table */}
      {routes.length === 0 ? (
        <div className="bg-white border border-dashed border-gray-300 rounded-xl p-10 text-center">
          <GitBranch size={32} className="text-gray-300 mx-auto mb-3" />
          <p className="text-gray-500 font-medium mb-1">No routing rules yet</p>
          <p className="text-sm text-gray-400">
            Add rules below to route specific events to your configured channels.
          </p>
        </div>
      ) : (
        <div className="bg-white border border-gray-200 rounded-xl overflow-hidden">
          <table className="w-full text-sm">
            <thead>
              <tr className="bg-gray-50 border-b border-gray-200">
                <th className="text-left px-4 py-3 font-medium text-gray-600">Event</th>
                <th className="text-left px-4 py-3 font-medium text-gray-600">Channel</th>
                <th className="text-left px-4 py-3 font-medium text-gray-600">Type</th>
                <th className="w-12 px-4 py-3" />
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {routes.map((route) => (
                <tr key={route.id} className="hover:bg-gray-50 transition-colors">
                  <td className="px-4 py-3">
                    {EVENTS[route.event] ?? (
                      <span className="text-gray-400">{route.event} (never sent, remove this rule)</span>
                    )}
                  </td>
                  <td className="px-4 py-3 text-gray-700">{route.channelName}</td>
                  <td className="px-4 py-3">
                    <span className="text-xs text-gray-500">
                      {CHANNEL_TYPE_LABELS[route.channelType] ?? route.channelType}
                    </span>
                  </td>
                  <td className="px-4 py-3 text-right">
                    <button
                      onClick={() => handleDeleteRoute(route.id)}
                      disabled={deletingId === route.id}
                      className="text-gray-400 hover:text-red-500 transition-colors disabled:opacity-40"
                      aria-label="Delete route"
                    >
                      <Trash2 size={14} />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* Add route form */}
      <div className="bg-white border border-gray-200 rounded-xl p-5">
        <h3 className="text-sm font-semibold text-gray-700 mb-4">Add Routing Rule</h3>

        {channels.length === 0 ? (
          <p className="text-sm text-gray-400">
            You need to configure at least one channel before creating routing rules.
          </p>
        ) : (
          <form onSubmit={handleAddRoute} className="flex items-end gap-3 flex-wrap">
            <div className="flex-1 min-w-[180px]">
              <label className="block text-xs font-medium text-gray-600 mb-1">Event</label>
              <select
                value={newEvent}
                onChange={(e) => setNewEvent(e.target.value)}
                className={`${selectClass} w-full`}
              >
                <option value="">Select event…</option>
                {Object.entries(EVENTS).map(([ev, label]) => (
                  <option key={ev} value={ev}>
                    {label}
                  </option>
                ))}
              </select>
            </div>

            <div className="flex-shrink-0 text-gray-400 text-sm pb-2">→</div>

            <div className="flex-1 min-w-[160px]">
              <label className="block text-xs font-medium text-gray-600 mb-1">Channel</label>
              <select
                value={newChannelId}
                onChange={(e) => setNewChannelId(e.target.value)}
                className={`${selectClass} w-full`}
              >
                <option value="">Select channel…</option>
                {channels.map((ch) => (
                  <option key={ch.id} value={ch.id}>
                    {ch.name}
                  </option>
                ))}
              </select>
            </div>

            <button
              type="submit"
              disabled={adding}
              className="bg-gray-900 text-white text-sm px-4 py-2 rounded-lg hover:bg-gray-700 transition-colors disabled:opacity-50 flex-shrink-0"
            >
              {adding ? 'Adding…' : 'Add Rule'}
            </button>
          </form>
        )}

        {addError && (
          <p className="mt-3 text-sm text-red-600 bg-red-50 border border-red-200 px-3 py-2 rounded-lg">
            {addError}
          </p>
        )}
      </div>
    </div>
  );
}
