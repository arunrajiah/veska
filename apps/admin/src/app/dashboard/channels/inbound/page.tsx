import { apiFetch } from '@/lib/api.js';
import { errorText } from '../../settings/_errors.js';
import { ConnectChannels, type ChannelLink, type Connection } from './_components.js';

export default async function ConnectChannelsPage() {
  let connections: Connection[] = [];
  let links: ChannelLink[] = [];
  let error = '';
  try {
    [connections, links] = await Promise.all([
      apiFetch<Connection[]>('/api/v1/channels', ''),
      apiFetch<ChannelLink[]>('/api/v1/channels/links', ''),
    ]);
  } catch (err) {
    error = errorText(err, 'Could not load the channels.');
  }
  return (
    <>
      {error && (
        <p className="m-4 text-sm text-red-600 bg-red-50 border border-red-200 px-3 py-2 rounded-lg">{error}</p>
      )}
      <ConnectChannels initialConnections={connections} initialLinks={links} />
    </>
  );
}
