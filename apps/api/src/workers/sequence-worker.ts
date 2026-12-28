// CRM background jobs on the "crm" queue:
//  - crm.run_sequences    every 5 minutes: run due sales-sequence steps
//  - crm.rescore_contacts daily: refresh lead scores so engagement decay shows up
//  - crm.sync_mailboxes   every 5 minutes, on its own "crm-mail" queue so slow mail servers never delay sequences
//  - crm.calls            every 5 minutes, also on "crm-mail": retry transcripts, end lost calls, forget old anonymous chats
//  - crm.daily_digest     daily: pipeline digest to channels routed for 'crm.daily_digest'

import type { Job, Queue } from 'bullmq';
import type { QueueService } from '@veska/core';
import { sql } from 'drizzle-orm';
import { runDueEnrollments } from '../lib/sequence-runner.js';
import { scoreAndPersist } from '../routes/crm-intel.js';
import { buildDigest } from '../lib/crm-ai.js';
import { notifyEvent } from '../lib/notify.js';
import { syncDueMailboxes } from '../lib/mailbox.js';
import { closeLostCalls, transcribeWaiting } from '../lib/calls.js';
import { forgetOldChats } from '../lib/chat.js';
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
      // 03:00 UTC is morning across Asia and Europe, before the US day starts.
      await queue?.add('crm.daily_digest', {}, { repeat: { pattern: '0 3 * * *' }, jobId: 'crm-digest-repeatable' });
      const mail: Queue | undefined =
        typeof svc.getQueue === 'function' ? (svc.getQueue('crm-mail') as Queue) : (svc.queues?.get('crm-mail') as Queue | undefined);
      await mail?.add('crm.sync_mailboxes', {}, { repeat: { every: SEQUENCE_INTERVAL_MS }, jobId: 'crm-mail-repeatable' });
      await mail?.add('crm.calls', {}, { repeat: { every: SEQUENCE_INTERVAL_MS }, jobId: 'crm-calls-repeatable' });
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
      } else if (job.name === 'crm.daily_digest') {
        // Only tenants that routed the digest to a channel receive it.
        const tenants = (await sharedDb.execute(sql`
          SELECT DISTINCT "tenantId" FROM "notificationRoutes" WHERE event IN ('crm.daily_digest', '*')
        `)) as unknown as Array<{ tenantId: string }>;
        for (const t of tenants) {
          try {
            const d = await buildDigest(t.tenantId, null);
            if (!d.atRisk.length && !d.overdueTasks && !d.dueToday && !d.hotLeads.length && !d.closingThisWeek.length) continue;
            await notifyEvent(t.tenantId, 'crm.daily_digest', { title: 'Your pipeline today', text: d.text, link: '/dashboard/crm/insights' });
          } catch (err) {
            console.error(`[SequenceWorker] digest failed for ${t.tenantId}:`, err instanceof Error ? err.message : err);
          }
        }
      }
    },
    1, // one runner at a time; claims are also lease-protected
  );

  queueService.registerWorker(
    'crm-mail',
    async (job: Job) => {
      if (job.name === 'crm.calls') {
        await closeLostCalls();
        await transcribeWaiting();
        await forgetOldChats();
        return;
      }
      const r = await syncDueMailboxes();
      if (r.logged || r.failed) console.info('[MailboxSync]', JSON.stringify(r));
    },
    1,
  );
}
