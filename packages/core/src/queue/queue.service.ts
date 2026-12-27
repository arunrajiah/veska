import { Queue, Worker, type Job } from 'bullmq';
import type { Redis as IORedis } from 'ioredis';
import type { JobName, JobPayload } from './jobs.js';

type Handler = (job: Job) => Promise<void>;

export class QueueService {
  private workers = new Map<string, { worker: Worker; handlers: Handler[] }>();
  private queues = new Map<string, Queue>();

  constructor(private redis: IORedis) {}

  private getQueue(name: string): Queue {
    let queue = this.queues.get(name);
    if (!queue) {
      queue = new Queue(name, { connection: this.redis });
      this.queues.set(name, queue);
    }
    return queue;
  }

  async enqueue<T extends JobName>(
    jobName: T,
    payload: JobPayload<T>,
    options?: {
      delay?: number;
      priority?: number;
      attempts?: number;
      jobId?: string;
    },
  ): Promise<string> {
    // Route jobs to queues by prefix (e.g. "process.*" → "process" queue)
    const queueName = jobName.split('.')[0] ?? 'default';
    const queue = this.getQueue(queueName);

    const job = await queue.add(jobName, payload, {
      delay: options?.delay,
      priority: options?.priority,
      attempts: options?.attempts ?? 3,
      backoff: { type: 'exponential', delay: 2000 },
      jobId: options?.jobId,
      removeOnComplete: { count: 1000 },
      removeOnFail: { count: 500 },
    });

    return job.id ?? jobName;
  }

  /**
   * Handle jobs of a queue. Every handler of a queue sees every job, so each one checks
   * `job.name`. They share one worker: BullMQ gives a job to a single worker, so with
   * separate workers a job could go to one that ignores it and be marked as done.
   */
  registerWorker<T extends JobName>(
    queueName: string,
    handler: (job: Job<JobPayload<T>>) => Promise<void>,
    concurrency = 5,
  ): Worker {
    const existing = this.workers.get(queueName);
    if (existing) {
      existing.handlers.push(handler as Handler);
      return existing.worker;
    }
    const handlers: Handler[] = [handler as Handler];
    const worker = new Worker(
      queueName,
      async (job) => {
        for (const handle of handlers) await handle(job);
      },
      { connection: this.redis, concurrency },
    );
    worker.on('failed', (job, err) => console.error(`[queue] ${job?.name ?? queueName} failed:`, err.message));
    this.workers.set(queueName, { worker, handlers });
    return worker;
  }

  /** Run a job on a schedule. Registering the same schedule again changes nothing. */
  async repeat(jobName: string, schedule: { every: number } | { pattern: string }, jobId: string): Promise<void> {
    await this.getQueue(jobName.split('.')[0] ?? 'default').add(jobName, {}, {
      repeat: schedule,
      jobId,
      removeOnComplete: { count: 100 },
      removeOnFail: { count: 100 },
    });
  }

  async close(): Promise<void> {
    await Promise.all([...this.workers.values()].map((w) => w.worker.close()));
    await Promise.all([...this.queues.values()].map((q) => q.close()));
  }
}
