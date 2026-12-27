import { Hono, type Context } from 'hono';
import { zValidator } from '@hono/zod-validator';
import { z } from 'zod';
import type { TenantContext } from '../middleware/tenant-context.js';
import type { SessionContext } from '../middleware/session.js';
import { exceedsOwnAccess } from '../lib/access-grants.js';
import { handleRouteError } from '../lib/api-error.js';
import { SetupError, applySetup, loadProposal, proposeSetup, rollbackSetup, whatItGrants } from '../lib/setup-agent.js';
import { permissionsNeeded, type Workflow } from '../lib/workflow-rules.js';

type Vars = { Variables: TenantContext & SessionContext };
export const configRouter = new Hono<Vars>();

const fail = (c: Context<Vars>, err: unknown, where: string) =>
  err instanceof SetupError ? c.json({ error: err.message }, 422) : handleRouteError(c, err, where);

configRouter.post(
  '/propose',
  zValidator('json', z.object({
    request: z.string().min(1).max(8000),
    conversationHistory: z.array(z.object({ role: z.string(), content: z.string() })).max(100).optional(),
  })),
  async (c) => {
    try {
      const { request, conversationHistory } = c.req.valid('json');
      return c.json(await proposeSetup(c.get('tenantCtx').tenantId, request, conversationHistory), 201);
    } catch (err) {
      return fail(c, err, 'POST /config/propose');
    }
  },
);

/** The id of a proposal, or "latest" for the one the chat has just shown. */
configRouter.post('/apply/:diffId', async (c) => {
  try {
    const { tenantId, identityId } = c.get('tenantCtx');
    const diff = await loadProposal(tenantId, c.req.param('diffId'));
    if (!diff) return c.json({ error: 'There is no open proposal to apply' }, 404);
    const grants = whatItGrants(diff);
    const refusal = await exceedsOwnAccess(c, [...grants.capabilities, ...(grants.workflows as Workflow[]).flatMap(permissionsNeeded)]);
    if (refusal) return c.json({ error: refusal }, 403);
    return c.json(await applySetup(tenantId, diff, identityId));
  } catch (err) {
    return fail(c, err, 'POST /config/apply/:diffId');
  }
});

configRouter.post('/rollback/:configVersionId', async (c) => {
  try {
    const { tenantId, identityId } = c.get('tenantCtx');
    return c.json({ success: true, undone: await rollbackSetup(tenantId, c.req.param('configVersionId'), identityId) });
  } catch (err) {
    return fail(c, err, 'POST /config/rollback/:configVersionId');
  }
});
