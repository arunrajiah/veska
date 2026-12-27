import { Hono } from 'hono';
import { startFromWebhook } from '../lib/workflows.js';

/** Public: POST /hooks/workflows/:id/:key starts a workflow with a webhook trigger. */
export const workflowHooksRouter = new Hono();

workflowHooksRouter.post('/:id/:key', async (c) => {
  const body = await c.req.text();
  if (body.length > 200_000) return c.json({ error: 'Too large' }, 413);
  let payload: unknown = {};
  try {
    if (body) payload = JSON.parse(body);
  } catch {
    return c.json({ error: 'The body must be JSON' }, 400);
  }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return c.json({ error: 'The body must be a JSON object' }, 400);
  const ok = await startFromWebhook(c.req.param('id'), c.req.param('key'), payload as Record<string, unknown>);
  return ok ? c.json({ ok: true }, 202) : c.json({ error: 'Not found' }, 404);
});
