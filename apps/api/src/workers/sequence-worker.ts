// CRM background jobs on the "crm" queue:
//  - crm.run_sequences    every 5 minutes: run due sales-sequence steps
//  - crm.rescore_contacts daily: refresh lead scores so engagement decay shows up

import type { Job, Queue } from 'bullmq';
import type { QueueService } from '@veska/core';
import { sql } from 'drizzle-orm';
import { runDueEnrollments } from '../lib/sequence-runner.js';
import { scoreAndPersist } from '../routes/crm-intel.js';
import { sharedDb } from '../shared.js';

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
      await queue?.add('crm.rescore_contacts', {}, { repeat: { every: 24 * 60 * 60 * 1000 }, jobId: 'crm-rescore-repeatable' });
    } catch (err) {
      console.warn('[SequenceWorker] Could not register repeatable job:', err);
    }
  })();

  queueService.registerWorker(
    'crm',
    async (job: Job) => {
      if (job.name === 'crm.run_sequences') {
        const r = await runDueEnrollments({ limit: 500 });
        if (r.processed) console.info('[SequenceWorker]', JSON.stringify(r));
      } else if (job.name === 'crm.rescore_contacts') {
        const tenants = (await sharedDb.execute(sql`SELECT DISTINCT "tenantId" FROM "crmContacts"`)) as unknown as Array<{ tenantId: string }>;
        for (const t of tenants) {
          try {
            await scoreAndPersist(t.tenantId, null);
          } catch (err) {
            console.error(`[SequenceWorker] rescoring failed for ${t.tenantId}:`, err instanceof Error ? err.message : err);
          }
        }
      }
    },
    1, // one runner at a time; claims are also lease-protected
  );
}
