'use client';

import { useState } from 'react';
import { X, Plus } from 'lucide-react';
import { apiFetch } from '@/lib/api-client';
import { errorText } from '../_errors';

/** The events the server sends to channels. */
const EVENTS = [
  { key: 'workflow.approval', label: 'Workflow is waiting for approval' },
  { key: 'workflow.notification', label: 'Workflow sends a notification' },
  { key: 'crm.hot_lead', label: 'Lead becomes hot' },
  { key: 'crm.missed_call', label: 'Missed call' },
  { key: 'crm.chat_waiting', label: 'Website visitor wants a person' },
  { key: 'crm.survey_low', label: 'Customer gives a low score' },
  { key: 'crm.renewal_due', label: 'Subscription renews or ends soon' },
  { key: 'crm.customer_at_risk', label: 'Customer may leave' },
  { key: 'crm.campaign_stopped', label: 'Campaign stopped by a problem' },
  { key: 'crm.daily_digest', label: 'Daily pipeline digest' },
  { key: '*', label: 'All events' },
];

type Channel = {
  id: string;
  name: string;
  type: string;
  enabled: boolean;
};

type Route = {
  id: string;
  event: string;
  channelId: string;
};

interface RoutingTableProps {
  routes: Route[];
  channels: Channel[];
}

export default function RoutingTable({
  routes: initialRoutes,
  channels,
}: RoutingTableProps) {
  const [routes, setRoutes] = useState<Route[]>(initialRoutes);
  const [selectedChannel, setSelectedChannel] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState<string | null>(null);
  const [error, setError] = useState('');

  function getRoutesForEvent(eventKey: string): Route[] {
    return routes.filter((r) => r.event === eventKey);
  }

  function getChannelById(id: string): Channel | undefined {
    return channels.find((c) => c.id === id);
  }

  async function addRoute(eventKey: string) {
    const channelId = selectedChannel[eventKey];
    if (!channelId) return;

    setError('');
    const optimisticId = `optimistic-${Date.now()}`;
    const optimistic: Route = { id: optimisticId, event: eventKey, channelId };

    setRoutes((prev) => [...prev, optimistic]);
    setSelectedChannel((prev) => ({ ...prev, [eventKey]: '' }));
    setLoading(optimisticId);

    try {
      const created = await apiFetch<Route>('/notification-channels/routes', {
        method: 'POST',
        body: JSON.stringify({ event: eventKey, channelId }),
      });
      setRoutes((prev) => prev.map((r) => (r.id === optimisticId ? created : r)));
    } catch (err) {
      setError(errorText(err));
      setRoutes((prev) => prev.filter((r) => r.id !== optimisticId));
    } finally {
      setLoading(null);
    }
  }

  async function removeRoute(routeId: string) {
    setError('');
    try {
      await apiFetch(`/notification-channels/routes/${routeId}`, { method: 'DELETE' });
      setRoutes((prev) => prev.filter((r) => r.id !== routeId));
    } catch (err) {
      setError(errorText(err));
    }
  }

  const activeChannels = channels.filter((c) => c.enabled);

  return (
    <div className="overflow-x-auto rounded-xl border border-gray-200">
      {error && <p className="px-4 py-3 text-sm text-red-700 bg-red-50">{error}</p>}
      <table className="min-w-full divide-y divide-gray-100">
        <thead className="bg-gray-50">
          <tr>
            <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider w-56">
              Event
            </th>
            <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
              Channels
            </th>
            <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider w-64">
              Add route
            </th>
          </tr>
        </thead>
        <tbody className="bg-white divide-y divide-gray-100">
          {EVENTS.map((event) => {
            const eventRoutes = getRoutesForEvent(event.key);
            const routedChannelIds = new Set(eventRoutes.map((r) => r.channelId));
            const availableChannels = activeChannels.filter((c) => !routedChannelIds.has(c.id));

            return (
              <tr key={event.key} className="hover:bg-gray-50 transition-colors">
                <td className="px-4 py-3">
                  <span className="text-sm font-medium text-gray-800">{event.label}</span>
                  <p className="text-xs text-gray-400 font-mono mt-0.5">{event.key}</p>
                </td>
                <td className="px-4 py-3">
                  <div className="flex flex-wrap gap-1.5">
                    {eventRoutes.length === 0 ? (
                      <span className="text-xs text-gray-400 italic">No channels</span>
                    ) : (
                      eventRoutes.map((route) => {
                        const channel = getChannelById(route.channelId);
                        return (
                          <span
                            key={route.id}
                            className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-medium border ${
                              loading === route.id
                                ? 'bg-gray-100 text-gray-400 border-gray-200'
                                : 'bg-blue-50 text-blue-700 border-blue-200'
                            }`}
                          >
                            {channel?.name ?? route.channelId}
                            <button
                              onClick={() => removeRoute(route.id)}
                              className="ml-0.5 hover:text-red-600 transition-colors"
                              aria-label={`Remove ${channel?.name ?? route.channelId}`}
                            >
                              <X size={10} />
                            </button>
                          </span>
                        );
                      })
                    )}
                  </div>
                </td>
                <td className="px-4 py-3">
                  {availableChannels.length === 0 ? (
                    <span className="text-xs text-gray-400">
                      {activeChannels.length === 0 ? 'No enabled channels' : 'All channels routed'}
                    </span>
                  ) : (
                    <div className="flex items-center gap-2">
                      <select
                        value={selectedChannel[event.key] ?? ''}
                        onChange={(e) =>
                          setSelectedChannel((prev) => ({ ...prev, [event.key]: e.target.value }))
                        }
                        className="text-sm border border-gray-300 rounded-lg px-2 py-1.5 bg-white text-gray-700 focus:outline-none focus:ring-2 focus:ring-blue-500"
                      >
                        <option value="">Select channel…</option>
                        {availableChannels.map((c) => (
                          <option key={c.id} value={c.id}>
                            {c.name}
                          </option>
                        ))}
                      </select>
                      <button
                        onClick={() => addRoute(event.key)}
                        disabled={!selectedChannel[event.key]}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium rounded-lg bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
                      >
                        <Plus size={12} />
                        Add
                      </button>
                    </div>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
