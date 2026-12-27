import { Hono, type Context } from 'hono';
import { sql } from 'drizzle-orm';
import { ZodError } from 'zod';
import { sharedDb, sharedLlm } from '../shared.js';
import type { TenantContext } from '../middleware/tenant-context.js';
import type { SessionContext } from '../middleware/session.js';
import { handleRouteError } from '../lib/api-error.js';
import { can, loadAccess } from '../lib/permissions.js';
import { aiLimit } from '../lib/rate-limiters.js';
import {
  ACTION_TYPES, CRM_EVENTS, ENTITY_TYPES, WORKFLOW_TEMPLATES, activationProblem, parseWorkflow, permissionsNeeded, type Workflow,
} from '../lib/workflow-rules.js';
import { decideRun, loadWorkflow, startWorkflow, testRun, workflowHookUrl, findRecords } from '../lib/workflows.js';

type Row = Record<string, unknown>;
type Vars = { Variables: TenantContext & SessionContext };
const rowsOf = (r: unknown): Row[] => (r as { rows?: Row[] }).rows ?? (r as Row[]) ?? [];

export const workflowsRouter = new Hono<Vars>();

const present = (r: Row) => ({
  id: r['id'],
  name: r['name'],
  description: r['description'],
  status: r['status'],
  enabled: r['enabled'],
  trigger: r['trigger'],
  conditions: r['conditions'] ?? [],
  actions: r['steps'] ?? [],
  ...((r['trigger'] as Row | null)?.['type'] === 'webhook' ? { webhookUrl: workflowHookUrl(String(r['id'])) } : {}),
  lastRunAt: r['lastRunAt'] ?? null,
  createdAt: r['createdAt'],
  updatedAt: r['updatedAt'],
});

const presentRun = (r: Row) => ({
  ...r,
  triggeredAt: r['startedAt'],
  duration: r['completedAt'] ? new Date(String(r['completedAt'])).getTime() - new Date(String(r['startedAt'])).getTime() : undefined,
});

/** The parsed workflow, or the response that says why it cannot be saved. */
async function readWorkflow(c: Context<Vars>): Promise<Workflow | Response> {
  let wf: Workflow;
  try {
    wf = parseWorkflow(await c.req.json());
  } catch (err) {
    const issue = err instanceof ZodError ? err.issues[0] : undefined;
    return c.json({ error: issue ? `${issue.path.join('.')}: ${issue.message}` : 'Invalid workflow' }, 400);
  }
  const problem = wf.status === 'active' ? activationProblem(wf) : null;
  if (problem) return c.json({ error: problem }, 400);
  const { capabilities } = await loadAccess(c.get('tenantCtx').tenantId, c.get('userId'));
  const missing = permissionsNeeded(wf).find((p) => !can(capabilities, p));
  if (missing) return c.json({ error: `This workflow does something you may not do yourself (${missing})` }, 403);
  return wf;
}

workflowsRouter.get('/', async (c) => {
  const rows = rowsOf(await sharedDb.execute(sql`
    SELECT d.*, (SELECT max(r."startedAt") FROM "workflowRuns" r WHERE r."workflowId" = d.id) AS "lastRunAt"
    FROM "workflowDefinitions" d WHERE d."tenantId"::text = ${c.get('tenantCtx').tenantId} AND d.status <> 'deleted' ORDER BY d."createdAt" DESC
  `));
  return c.json(rows.map(present));
});

workflowsRouter.post('/', async (c) => {
  try {
    const wf = await readWorkflow(c);
    if (wf instanceof Response) return wf;
    const row = rowsOf(await sharedDb.execute(sql`
      INSERT INTO "workflowDefinitions" ("tenantId", name, description, trigger, conditions, steps, "entryStep", status, enabled)
      VALUES (${c.get('tenantCtx').tenantId}::uuid, ${wf.name}, ${wf.description ?? null}, ${JSON.stringify(wf.trigger)}::jsonb,
        ${JSON.stringify(wf.conditions)}::jsonb, ${JSON.stringify(wf.actions)}::jsonb, '0', ${wf.status}, ${wf.status === 'active'}) RETURNING *
    `))[0]!;
    return c.json(present(row), 201);
  } catch (err) {
    return handleRouteError(c, err, 'POST /workflows');
  }
});

// ── Fixed paths, before /:id ──────────────────────────────────

workflowsRouter.get('/templates', (c) => c.json(WORKFLOW_TEMPLATES));

workflowsRouter.post('/ai-suggest', aiLimit, async (c) => {
  const body = await c.req.json<{ description?: string }>().catch(() => ({}) as { description?: string });
  if (!body.description?.trim()) return c.json({ error: 'description is required' }, 400);
  const system = `You design workflow automations. Return only JSON of this shape:
{"name": string, "description": string,
 "trigger": {"type": "entity_created"|"entity_updated"|"event"|"schedule"|"webhook"|"manual", "entityType"?: string, "event"?: string, "fieldName"?: string, "newValue"?: string, "cron"?: string},
 "conditions": [{"field": string, "operator": "eq"|"ne"|"gt"|"gte"|"lt"|"lte"|"contains", "value": string}],
 "actions": [{"type": one of ${ACTION_TYPES.join(', ')}, "emailTo"?, "emailSubject"?, "emailBody"?, "message"?, "fieldName"?, "fieldValue"?, "recordEntityType"?, "recordData"?: [{"key","value"}], "webhookUrl"?, "prompt"?, "outputField"?, "waitMinutes"?}]}
Entity types: ${ENTITY_TYPES.join(', ')}. Events: ${CRM_EVENTS.join(', ')}.
A schedule (cron, UTC) with an entityType runs once for each record that meets the conditions. Extra fields for conditions: daysOverdue (Invoice), daysUntilExpiry (Contract), hoursOpen (all).
Texts can use {{fieldName}} from the record. For free email text set "emailTemplate": "custom".`;
  let content: string;
  try {
    content = (await sharedLlm.complete({ system, messages: [{ role: 'user', content: body.description.slice(0, 4000) }], maxTokens: 1500 })).content;
  } catch (err) {
    console.error('[workflows] AI suggestion failed:', err);
    return c.json({ error: 'The AI provider is not available. Check the AI settings.' }, 503);
  }
  try {
    // Always a draft: the user reviews it before anything runs.
    return c.json({ ...parseWorkflow(JSON.parse(content.slice(content.indexOf('{'), content.lastIndexOf('}') + 1))), status: 'draft' });
  } catch {
    return c.json({ error: 'Could not turn that into a workflow. Try describing it in more detail.' }, 422);
  }
});

workflowsRouter.get('/runs', async (c) => {
  const { tenantId } = c.get('tenantCtx');
  const status = c.req.query('status') ?? null;
  const workflowId = c.req.query('workflowId') ?? null;
  const rows = rowsOf(await sharedDb.execute(sql`
    SELECT r.*, d.name AS "workflowName" FROM "workflowRuns" r JOIN "workflowDefinitions" d ON d.id = r."workflowId"
    WHERE r."tenantId"::text = ${tenantId} AND (${status}::text IS NULL OR r.status = ${status}) AND (${workflowId}::text IS NULL OR r."workflowId"::text = ${workflowId})
    ORDER BY r."startedAt" DESC LIMIT 100
  `));
  return c.json(rows.map(presentRun));
});

async function stepsFor(tenantId: string, runIds: string[]): Promise<Map<string, Row[]>> {
  const out = new Map<string, Row[]>();
  if (!runIds.length) return out;
  for (const s of rowsOf(await sharedDb.execute(sql`
    SELECT * FROM "workflowRunSteps" WHERE "tenantId" = ${tenantId}
      AND "workflowRunId" IN (SELECT jsonb_array_elements_text(${JSON.stringify(runIds)}::jsonb)) ORDER BY "createdAt"
  `))) {
    const key = String(s['workflowRunId']);
    out.set(key, [...(out.get(key) ?? []), { ...s, name: s['stepName'], output: s['errorMessage'] ?? s['output'] }]);
  }
  return out;
}

workflowsRouter.get('/runs/:runId', async (c) => {
  const { tenantId } = c.get('tenantCtx');
  const run = rowsOf(await sharedDb.execute(sql`SELECT * FROM "workflowRuns" WHERE id::text = ${c.req.param('runId')} AND "tenantId"::text = ${tenantId}`))[0];
  if (!run) return c.json({ error: 'Workflow run not found' }, 404);
  const id = String(run['id']);
  return c.json({ ...presentRun(run), steps: (await stepsFor(tenantId, [id])).get(id) ?? [] });
});

workflowsRouter.post('/runs/:runId/approve', async (c) => {
  const body = await c.req.json<{ approved?: unknown }>().catch(() => ({}) as { approved?: unknown });
  if (typeof body.approved !== 'boolean') return c.json({ error: 'approved must be true or false' }, 400);
  const done = await decideRun(c.get('tenantCtx').tenantId, c.req.param('runId'), body.approved);
  return done ? c.json({ success: true }) : c.json({ error: 'This run is not waiting for a decision' }, 409);
});

// ── One workflow ──────────────────────────────────────────────

workflowsRouter.get('/:id', async (c) => {
  const row = rowsOf(await sharedDb.execute(sql`
    SELECT * FROM "workflowDefinitions" WHERE id::text = ${c.req.param('id')} AND "tenantId"::text = ${c.get('tenantCtx').tenantId} AND status <> 'deleted'
  `))[0];
  return row ? c.json(present(row)) : c.json({ error: 'Workflow not found' }, 404);
});

workflowsRouter.put('/:id', async (c) => {
  try {
    const wf = await readWorkflow(c);
    if (wf instanceof Response) return wf;
    const row = rowsOf(await sharedDb.execute(sql`
      UPDATE "workflowDefinitions" SET name = ${wf.name}, description = ${wf.description ?? null}, trigger = ${JSON.stringify(wf.trigger)}::jsonb,
        conditions = ${JSON.stringify(wf.conditions)}::jsonb, steps = ${JSON.stringify(wf.actions)}::jsonb,
        status = ${wf.status}, enabled = ${wf.status === 'active'}, "updatedAt" = now()
      WHERE id::text = ${c.req.param('id')} AND "tenantId"::text = ${c.get('tenantCtx').tenantId} AND status <> 'deleted' RETURNING *
    `))[0];
    return row ? c.json(present(row)) : c.json({ error: 'Workflow not found' }, 404);
  } catch (err) {
    return handleRouteError(c, err, 'PUT /workflows/:id');
  }
});

// The run history refers to the definition, so it is hidden rather than removed.
workflowsRouter.delete('/:id', async (c) => {
  const gone = rowsOf(await sharedDb.execute(sql`
    UPDATE "workflowDefinitions" SET status = 'deleted', enabled = false, "updatedAt" = now()
    WHERE id::text = ${c.req.param('id')} AND "tenantId"::text = ${c.get('tenantCtx').tenantId} AND status <> 'deleted' RETURNING id
  `));
  return gone.length ? c.json({ success: true }) : c.json({ error: 'Workflow not found' }, 404);
});

workflowsRouter.get('/:id/runs', async (c) => {
  const { tenantId } = c.get('tenantCtx');
  const runs = rowsOf(await sharedDb.execute(sql`
    SELECT * FROM "workflowRuns" WHERE "workflowId"::text = ${c.req.param('id')} AND "tenantId"::text = ${tenantId} ORDER BY "startedAt" DESC LIMIT 50
  `));
  const steps = await stepsFor(tenantId, runs.map((r) => String(r['id'])));
  return c.json({ runs: runs.map((r) => ({ ...presentRun(r), steps: steps.get(String(r['id'])) ?? [] })) });
});

workflowsRouter.post('/:id/test-run', async (c) => {
  const def = await loadWorkflow(c.get('tenantCtx').tenantId, c.req.param('id'));
  if (!def) return c.json({ error: 'Workflow not found' }, 404);
  return c.json({ runId: await testRun(def), message: 'Test run started. Nothing is sent or changed.' }, 201);
});

workflowsRouter.post('/:id/trigger', async (c) => {
  const { tenantId } = c.get('tenantCtx');
  const body = await c.req.json<{ context?: Row; recordId?: string }>().catch(() => ({}) as { context?: Row; recordId?: string });
  const def = await loadWorkflow(tenantId, c.req.param('id'));
  if (!def || def.status !== 'active') return c.json({ error: 'Workflow not found or not active' }, 404);
  const type = def.trigger.entityType;
  const record = type && body.recordId ? (await findRecords(tenantId, type, { id: body.recordId }))[0] : undefined;
  if (body.recordId && !record) return c.json({ error: 'Record not found' }, 404);
  const runId = await startWorkflow(def, {
    triggeredBy: 'manual', entityType: record ? type : undefined, recordId: record ? body.recordId : undefined, record: { ...body.context, ...record },
  });
  return c.json({ runId }, 201);
});
