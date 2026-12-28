import { sql } from 'drizzle-orm';
import type { Job } from 'bullmq';
import type {
  Database,
  QueueService,
  LLMProvider,
  AnomalyRecord,
  AnomalySummaryJob,
} from '@veska/core';
import { withActuals, type BudgetPeriod } from '../lib/budget-actuals.js';
import { OVERDUE, OWED } from '../lib/invoice-sql.js';

// ──────────────────────────────────────────────────────────────
// Anomaly detection worker
// ──────────────────────────────────────────────────────────────
//
// Registers two workers:
//
//  1. A repeatable BullMQ job on the "ai" queue that runs every 6 hours.
//     It scans all tenants for four anomaly categories and enqueues an
//     'ai.anomaly_summary' job for each tenant that has anomalies.
//
//  2. A worker for 'ai.anomaly_summary' that calls the LLM to produce
//     a natural language summary and stores it as an entityRecord of
//     entityType='AIAlert'.

interface TenantRow {
  id: string;
}

interface BudgetLineRow extends BudgetPeriod {
  lineItemId: string;
  budgetId: string;
  budgetName: string;
  currency: string;
  category: string;
  entityType: string;
  plannedAmount: string;
}

interface SlaBreachRow {
  ticketId: string;
  number: string;
  title: string;
  priority: string;
  slaHours: number;
  createdAt: string;
}

interface OverdueInvoiceRow {
  invoiceId: string;
  number: string | null;
  dueDate: string;
  amount: string;
  currency: string;
}

interface ExpiringContractRow {
  contractId: string;
  title: string;
  endDate: string;
}

type Check = (db: Database, tenantId: string) => Promise<AnomalyRecord[]>;

/** Spending more than 10% over plan. Invoice lines are income, so going over plan there is good news. */
const budgetOverruns: Check = async (db, tenantId) => {
  const result = await db.execute(sql`
    SELECT
      bli.id AS "lineItemId", bli.category, bli."entityType", bli."plannedAmount",
      b.id AS "budgetId", b.name AS "budgetName", b.currency,
      b."fiscalYear", b.period, b.quarter, b.month
    FROM "budgetLineItems" bli
    JOIN "budgets" b ON b.id = bli."budgetId" AND b."tenantId" = bli."tenantId"
    WHERE b."tenantId" = ${tenantId}
      AND b.status IN ('approved', 'active')
      AND bli."entityType" IS NOT NULL
      AND bli."entityType" NOT IN ('', 'Invoice')
    ORDER BY b.id, bli."sortOrder"
  `);

  const budgets = new Map<string, BudgetLineRow[]>();
  for (const line of result.rows as unknown as BudgetLineRow[]) {
    budgets.set(line.budgetId, [...(budgets.get(line.budgetId) ?? []), line]);
  }

  const anomalies: AnomalyRecord[] = [];
  for (const lines of budgets.values()) {
    for (const line of await withActuals(db, tenantId, lines[0]!, lines)) {
      const planned = Number(line.plannedAmount);
      const actual = line.actualAmount;
      if (actual <= planned * 1.1) continue;
      const overPct = planned > 0 ? Math.round(((actual - planned) / planned) * 100) : null;
      const over = overPct === null ? 'has spending but nothing planned' : `is ${overPct}% over plan`;
      anomalies.push({
        type: 'budget_overrun',
        description: `Budget "${line.budgetName}" line "${line.category}" ${over} (actual: ${actual.toFixed(2)} ${line.currency}, planned: ${planned.toFixed(2)} ${line.currency})`,
        entityId: line.lineItemId,
        metadata: {
          budgetId: line.budgetId,
          budgetName: line.budgetName,
          plannedAmount: planned,
          actualAmount: actual,
          currency: line.currency,
          overPct,
        },
      });
    }
  }
  return anomalies;
};

/** High and critical tickets past their own SLA, by the rule the service desk uses. */
const slaBreaches: Check = async (db, tenantId) => {
  const result = await db.execute(sql`
    SELECT id AS "ticketId", number, title, priority, "slaHours",
      to_char("createdAt" AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI "UTC"') AS "createdAt"
    FROM "serviceTickets"
    WHERE "tenantId" = ${tenantId}
      AND status IN ('open', 'in-progress')
      AND priority IN ('high', 'critical')
      AND "createdAt" + ("slaHours" || ' hours')::interval < now()
    ORDER BY "serviceTickets"."createdAt"
  `);
  return (result.rows as unknown as SlaBreachRow[]).map((row) => ({
    type: 'sla_breach',
    description: `Service ticket ${row.number} "${row.title}" (priority: ${row.priority}) has been open since ${row.createdAt}, past its ${row.slaHours} hour target`,
    entityId: row.ticketId,
    metadata: { priority: row.priority, createdAt: row.createdAt, slaHours: row.slaHours },
  }));
};

const overdueInvoices: Check = async (db, tenantId) => {
  const result = await db.execute(sql`
    SELECT
      id AS "invoiceId",
      COALESCE(data->>'number', data->>'invoiceNumber') AS number,
      "veskaDay"(data->>'due_date', data->>'dueDate')::text AS "dueDate",
      ROUND(${OWED}, 2) AS amount,
      COALESCE(data->>'currency', 'USD') AS currency
    FROM "entityRecords"
    WHERE "tenantId" = ${tenantId}
      AND "entityType" = 'Invoice'
      AND "deletedAt" IS NULL
      AND ${OVERDUE}
    ORDER BY 3
  `);
  return (result.rows as unknown as OverdueInvoiceRow[]).map((row) => ({
    type: 'overdue_invoice',
    description: `Invoice ${row.number ?? row.invoiceId} was due on ${row.dueDate} and remains unpaid (owed: ${row.amount} ${row.currency})`,
    entityId: row.invoiceId,
    metadata: { dueDate: row.dueDate, amount: row.amount, currency: row.currency },
  }));
};

/** Active contracts that end within 30 days, today included. */
const expiringContracts: Check = async (db, tenantId) => {
  const result = await db.execute(sql`
    SELECT id AS "contractId", title, "endDate"::text AS "endDate"
    FROM "contracts"
    WHERE "tenantId" = ${tenantId}
      AND status = 'active'
      AND "endDate" BETWEEN CURRENT_DATE AND CURRENT_DATE + 30
    ORDER BY contracts."endDate"
  `);
  return (result.rows as unknown as ExpiringContractRow[]).map((row) => ({
    type: 'expiring_contract',
    description: `Contract "${row.title}" expires on ${row.endDate}`,
    entityId: row.contractId,
    metadata: { title: row.title, endDate: row.endDate },
  }));
};

const CHECKS = { budgetOverruns, slaBreaches, overdueInvoices, expiringContracts };

/**
 * Look for anomalies in every tenant and queue a summary for each that has some.
 * A check that fails is skipped, so it costs neither the tenant's other findings nor the other
 * tenants. The scan still ends in an error then, so the queue shows the job as failed.
 */
export async function scanAnomalies(db: Database, queueService: Pick<QueueService, 'enqueue'>): Promise<void> {
  const tenants = await db.execute(sql`SELECT id FROM "tenants" WHERE "deletedAt" IS NULL`);
  const failures: string[] = [];

  const attempt = async <T>(what: string, tenantId: string, run: () => Promise<T>): Promise<T | undefined> => {
    try {
      return await run();
    } catch (err) {
      console.error(`[AnomalyWorker] ${what} failed for tenant ${tenantId}:`, err);
      failures.push(`${what} (tenant ${tenantId})`);
      return undefined;
    }
  };

  for (const { id: tenantId } of tenants.rows as unknown as TenantRow[]) {
    const anomalies: AnomalyRecord[] = [];
    for (const [name, check] of Object.entries(CHECKS)) {
      anomalies.push(...((await attempt(name, tenantId, () => check(db, tenantId))) ?? []));
    }
    if (anomalies.length > 0) {
      await attempt('enqueue', tenantId, async () => {
        await queueService.enqueue('ai.anomaly_summary', { tenantId, anomalies });
        console.log(`[AnomalyWorker] Queued summary for tenant ${tenantId} with ${anomalies.length} anomalies`);
      });
    }
  }

  if (failures.length > 0) throw new Error(`Anomaly scan was incomplete: ${failures.join(', ')}`);
}

export function registerAnomalyWorker(
  queueService: QueueService,
  db: Database,
  llm: LLMProvider,
): void {
  // ── 1. Repeatable scanner — every 6 hours ──────────────────

  // Register the repeatable job by accessing the internal BullMQ Queue.
  // QueueService.getQueue is private, so we use a type-safe escape hatch.
  void (async () => {
    try {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const svc = queueService as any;
      // Try the private getQueue method first; fall back to the queues Map.
      const queue: import('bullmq').Queue | undefined =
        typeof svc.getQueue === 'function'
          ? (svc.getQueue('ai') as import('bullmq').Queue)
          : (svc.queues?.get('ai') as import('bullmq').Queue | undefined);

      if (queue != null) {
        await queue.add(
          'ai.scan_anomalies',
          {},
          {
            repeat: { every: 6 * 60 * 60 * 1000 }, // 6 hours in ms
            jobId: 'anomaly-scan-repeatable',
          },
        );
        console.log('[AnomalyWorker] Registered repeatable anomaly scan every 6 hours');
      }
    } catch (err) {
      console.warn('[AnomalyWorker] Could not register repeatable job:', err);
    }
  })();

  // Worker that handles each scan run
  queueService.registerWorker(
    'ai',
    async (job: Job) => {
      if (job.name !== 'ai.scan_anomalies') return;

      console.log('[AnomalyWorker] Running anomaly scan…');

      await scanAnomalies(db, queueService);
    },
    2,
  );

  // ── 2. Anomaly summary worker ──────────────────────────────

  queueService.registerWorker(
    'ai',
    async (job: Job) => {
      if (job.name !== 'ai.anomaly_summary') return;

      const { tenantId, anomalies } = job.data as AnomalySummaryJob;

      const system = `You are a business intelligence assistant for an ERP system. Summarize the following anomalies for a business manager in 2-3 concise sentences. Be specific with numbers and dates. Focus on the most critical issues first.`;

      const userMessage = `Anomalies detected for this business:\n${anomalies.map((a: AnomalyRecord, i: number) => `${i + 1}. [${a.type}] ${a.description}`).join('\n')}\n\nProvide a 2-3 sentence summary.`;

      // Without a summary the alert still lists what was found.
      let summary: string | null = null;

      try {
        const result = await llm.complete({
          system,
          messages: [{ role: 'user', content: userMessage }],
          maxTokens: 512,
        });
        summary = result.content.trim();
      } catch (err) {
        console.error(`[AnomalyWorker] LLM summary failed for tenant ${tenantId}:`, err);
      }

      const generatedAt = new Date().toISOString();
      const alertData = JSON.stringify({ summary, anomalies, generatedAt });

      // Store as AIAlert entityRecord
      try {
        await db.execute(sql`
          INSERT INTO "entityRecords" ("tenantId", "entityType", data, "createdAt", "updatedAt")
          VALUES (
            ${tenantId},
            'AIAlert',
            ${alertData}::jsonb,
            NOW(),
            NOW()
          )
        `);
        console.log(`[AnomalyWorker] Stored AIAlert for tenant ${tenantId}`);
      } catch (err) {
        console.error(`[AnomalyWorker] Failed to store AIAlert for tenant ${tenantId}:`, err);
      }
    },
    3,
  );

  console.log('[AnomalyWorker] Workers registered');
}
