// Marketing email, on its own "campaigns" queue so a long campaign never delays other jobs:
//  - campaigns.run      every minute: start campaigns that are due and send the next emails
//  - campaigns.surveys  every 5 minutes: ask customers whose ticket was solved

import type { Job, Queue } from 'bullmq';
import type { QueueService } from '@veska/core';
import { runCampaigns } from '../lib/campaigns.js';
import { askAfterTickets } from '../lib/surveys.js';

export function registerCampaignWorker(queueService: QueueService): void {
  void (async () => {
    try {
      // QueueService keeps getQueue private; same escape hatch as the other workers.
      const queue = (queueService as unknown as { getQueue(name: string): Queue }).getQueue('campaigns');
      await queue.add('campaigns.run', {}, { repeat: { every: 60_000 }, jobId: 'campaigns-run-repeatable', removeOnComplete: 100, removeOnFail: 100 });
      await queue.add('campaigns.surveys', {}, { repeat: { every: 5 * 60_000 }, jobId: 'campaigns-surveys-repeatable', removeOnComplete: 100, removeOnFail: 100 });
    } catch (err) {
      console.warn('[CampaignWorker] Could not register repeatable job:', err);
    }
  })();
  queueService.registerWorker(
    'campaigns',
    async (job: Job) => {
      if (job.name === 'campaigns.surveys') await askAfterTickets();
      else {
        const r = await runCampaigns();
        if (r.sent) console.info('[CampaignWorker]', JSON.stringify(r));
      }
    },
    1,
  );
}
