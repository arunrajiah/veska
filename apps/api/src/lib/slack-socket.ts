import { App } from '@slack/bolt';
import { sharedQueueService } from '../shared.js';
import { slackEvent, slackSocketConnections, type Connection, type Inbound } from './channels.js';

/** Hand a verified message to the worker. The job id drops provider redeliveries. */
export async function queueInbound(conn: Pick<Connection, 'id' | 'tenantId' | 'channel'>, msg: Inbound): Promise<void> {
  await sharedQueueService.enqueue(
    'process.inbound_message',
    { tenantId: conn.tenantId, channelName: conn.channel, rawMessage: msg },
    // One attempt: a retry could repeat something the agent has already done.
    { jobId: `in-${conn.id}-${msg.messageId.replace(/:/g, '_')}`, attempts: 1 },
  );
}

const apps = new Map<string, App>();

/** Socket mode lets Slack reach an installation that has no public address. */
export async function startSlackSocket(conn: Connection): Promise<void> {
  await stopSlackSocket(conn.tenantId);
  if (!conn.credentials['appToken']) return;
  const app = new App({ token: conn.credentials['botToken'], appToken: conn.credentials['appToken'], socketMode: true });
  app.message(async ({ message }) => {
    const msg = slackEvent(message as unknown as Record<string, unknown>);
    if (msg) await queueInbound(conn, msg);
  });
  app.error(async (err) => console.error('[slack]', err.message));
  await app.start();
  apps.set(conn.tenantId, app);
}

export async function stopSlackSocket(tenantId: string): Promise<void> {
  const app = apps.get(tenantId);
  apps.delete(tenantId);
  await app?.stop();
}

export async function startAllSlackSockets(): Promise<void> {
  for (const conn of await slackSocketConnections()) {
    await startSlackSocket(conn).catch((err: unknown) =>
      console.error(`[slack] could not connect tenant ${conn.tenantId}:`, err instanceof Error ? err.message : err));
  }
}

export async function stopAllSlackSockets(): Promise<void> {
  await Promise.allSettled([...apps.keys()].map(stopSlackSocket));
}
