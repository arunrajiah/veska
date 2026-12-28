import { apiFetch } from '@/lib/api.js';
import { ChannelsClient } from './_client.js';
import { errorText } from '../settings/_errors.js';

export interface NotifChannel {
  id: string;
  type: 'slack' | 'email' | 'webhook' | 'whatsapp' | 'telegram';
  name: string;
  config: Record<string, unknown>;
  enabled: boolean;
  createdAt: string;
}

export interface NotifRoute {
  id: string;
  event: string;
  channelId: string;
  channelName: string;
  channelType: string;
}

export default async function ChannelsPage() {
  let channels: NotifChannel[] = [];
  let routes: NotifRoute[] = [];
  let error = '';
  try {
    [channels, routes] = await Promise.all([
      apiFetch<NotifChannel[]>('/api/v1/notification-channels/channels', ''),
      apiFetch<NotifRoute[]>('/api/v1/notification-channels/routes', ''),
    ]);
  } catch (err) {
    error = errorText(err, 'Could not load the channels.');
  }

  return <ChannelsClient initialChannels={channels} initialRoutes={routes} loadError={error} />;
}
