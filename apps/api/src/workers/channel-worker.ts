import type { Job } from 'bullmq';
import type { InboundMessageJob, QueueService, SendMessageJob } from '@veska/core';
import { handleInbound, sendQueuedMessage } from '../lib/channel-inbox.js';
import { connectionFor, type Inbound } from '../lib/channels.js';

export function registerChannelWorkers(queueService: QueueService): void {
  queueService.registerWorker('process', async (job: Job) => {
    if (job.name !== 'process.inbound_message') return;
    const { tenantId, channelName, rawMessage } = job.data as InboundMessageJob;
    const conn = await connectionFor(tenantId, channelName);
    // Disconnected while the message was waiting.
    if (conn) await handleInbound(conn, rawMessage as Inbound);
  }, 10);

  queueService.registerWorker('channel', async (job: Job) => {
    if (job.name === 'channel.send_message') await sendQueuedMessage(job.data as SendMessageJob);
  });
}
