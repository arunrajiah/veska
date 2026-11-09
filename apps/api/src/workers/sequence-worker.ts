// Runs due sales-sequence steps every 5 minutes via a repeatable BullMQ job
// on the "crm" queue.

import type { Job, Queue } from 'bullmq';
import type { QueueService } from '@veska/core';
import { runDueEnrollments } from '../lib/sequence-runner.js';

export const SEQUENCE_INTERVAL_MS = 5 * 60 * 1000;

export function registerSequenceWorker(queueService: QueueService): void {
  void (async () => {
    try {
      // QueueService keeps getQueue private; same escape hatch as the anomaly worker.
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const svc = queueService as any;
      const queue: Queue | undefined =
        typeof svc.getQueue === 'function' ? (svc.getQueue('crm') as Queue) : (svc.queues?.get('crm') as Queue | undefined);
      await queue?.add('crm.run_sequences', {}, { repeat: { every: SEQUENCE_INTERVAL_MS }, jobId: 'crm-sequences-repeatable' });
    } catch (err) {
      console.warn('[SequenceWorker] Could not register repeatable job:', err);
    }
  })();

  queueService.registerWorker(
    'crm',
    async (job: Job) => {
      if (job.name !== 'crm.run_sequences') return;
      const r = await runDueEnrollments({ limit: 500 });
      if (r.processed) console.info('[SequenceWorker]', JSON.stringify(r));
    },
    1, // one runner at a time; claims are also lease-protected
  );
}
