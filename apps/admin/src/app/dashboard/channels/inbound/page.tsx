import { serverFetch } from '@/lib/api.js';
import { ConnectChannels, type ChannelLink, type Connection } from './_components.js';

async function load<T>(path: string): Promise<T[]> {
  try {
    const res = await serverFetch(path, { cache: 'no-store' });
    return res.ok ? ((await res.json()) as T[]) : [];
  } catch {
    return [];
  }
}

export default async function ConnectChannelsPage() {
  const [connections, links] = await Promise.all([
    load<Connection>('/api/v1/channels'),
    load<ChannelLink>('/api/v1/channels/links'),
  ]);
  return <ConnectChannels initialConnections={connections} initialLinks={links} />;
}
