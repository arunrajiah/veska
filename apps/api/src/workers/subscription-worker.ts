// Customer success, on its own "subscriptions" queue:
//  - subscriptions.run     every hour: start, renew and end what is due, warn before renewals
//  - subscriptions.health  every 6 hours: score customers and warn when one slips

import type { Job, Queue } from 'bullmq';
import type { QueueService } from '@veska/core';
import { refreshHealth } from '../lib/customer-health.js';
import { runSubscriptions } from '../lib/subscriptions.js';

export function registerSubscriptionWorker(queueService: QueueService): void {
  void (async () => {
    try {
      // QueueService keeps getQueue private; same escape hatch as the other workers.
      const queue = (queueService as unknown as { getQueue(name: string): Queue }).getQueue('subscriptions');
      await queue.add('subscriptions.run', {}, { repeat: { every: 60 * 60_000 }, jobId: 'subscriptions-run-repeatable', removeOnComplete: 100, removeOnFail: 100 });
      await queue.add('subscriptions.health', {}, { repeat: { every: 6 * 60 * 60_000 }, jobId: 'subscriptions-health-repeatable', removeOnComplete: 100, removeOnFail: 100 });
    } catch (err) {
      console.warn('[SubscriptionWorker] Could not register repeatable job:', err);
    }
  })();
  queueService.registerWorker('subscriptions', async (job: Job) => {
    if (job.name === 'subscriptions.health') await refreshHealth();
    else await runSubscriptions();
  }, 1);
}
