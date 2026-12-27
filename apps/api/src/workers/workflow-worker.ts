import type { Job } from 'bullmq';
import type { QueueService } from '@veska/core';
import { executeRun, handleCrmEvent, tick } from '../lib/workflows.js';

export function registerWorkflowWorker(queueService: QueueService): void {
  void queueService
    .repeat('workflow.tick', { every: 10_000 }, 'workflow-tick-repeatable')
    .catch((err) => console.warn('[workflows] could not schedule the tick:', err));

  queueService.registerWorker('workflow', async (job: Job) => {
    const data = job.data as Record<string, unknown>;
    if (job.name === 'workflow.tick') await tick();
    else if (job.name === 'workflow.run') await executeRun(String(data['runId']));
    else if (job.name === 'workflow.trigger') {
      await handleCrmEvent(String(data['tenantId']), String(data['workflowName']), (data['context'] ?? {}) as Record<string, unknown>);
    }
  });
}
