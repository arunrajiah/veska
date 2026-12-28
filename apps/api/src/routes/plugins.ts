import { Hono, type Context } from 'hono';
import { zValidator } from '@hono/zod-validator';
import { PluginManifestSchema } from '@veska/sdk';
import { z } from 'zod';
import type { TenantContext } from '../middleware/tenant-context.js';
import { handleRouteError } from '../lib/api-error.js';
import { readInbound, verifyInbound } from '../lib/plugin-rules.js';
import {
  OFFICIAL, PluginError, customAllowed, describe, disconnect, finishSignIn, installByHookKey, installPlugin, listPlugins, listRuns,
  queueInbound, redirectUri, retryRun, saveSettings, signInUrl, uninstallPlugin,
} from '../lib/plugins.js';

type C = Context<{ Variables: TenantContext }>;
export const pluginsRouter = new Hono<{ Variables: TenantContext }>();

const guarded = async (c: C, name: string, fn: () => Promise<Response>): Promise<Response> => {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof PluginError) return c.json({ error: err.message }, err.status);
    return handleRouteError(c, err, name);
  }
};

pluginsRouter.get('/', (c) => guarded(c, 'GET /plugins', async () =>
  c.json({ plugins: await listPlugins(c.get('tenantCtx').tenantId), redirectUri: redirectUri(), customAllowed: customAllowed() })));

/** After signing in with the other service the browser lands on the admin, which sends the result here. */
pluginsRouter.post('/oauth/finish', zValidator('json', z.record(z.string(), z.string())), (c) => guarded(c, 'POST /plugins/oauth/finish', async () => {
  const { tenantId, identityId } = c.get('tenantCtx');
  const i = await finishSignIn(tenantId, identityId, c.req.valid('json'));
  return c.json({ plugin: describe(i, i) });
}));

pluginsRouter.post('/custom', zValidator('json', z.object({ manifest: PluginManifestSchema, code: z.string().min(1).max(2_000_000) })), (c) =>
  guarded(c, 'POST /plugins/custom', async () => {
    if (!customAllowed()) throw new PluginError('This server only runs the official plugins. Set ALLOW_CUSTOM_PLUGINS=true to allow others.', 403);
    const { tenantId, identityId } = c.get('tenantCtx');
    const bundle = c.req.valid('json');
    if (OFFICIAL.has(bundle.manifest.id)) throw new PluginError('This name belongs to an official plugin', 409);
    const i = await installPlugin(tenantId, identityId, bundle.manifest.id, bundle);
    return c.json({ plugin: describe(i, i) }, 201);
  }));

pluginsRouter.post('/runs/:runId/retry', (c) => guarded(c, 'POST /plugins/runs/:runId/retry', async () => {
  if (!(await retryRun(c.get('tenantCtx').tenantId, c.req.param('runId') ?? ''))) throw new PluginError('Only failed runs can be tried again', 409);
  return c.json({ success: true });
}));

pluginsRouter.post('/:pluginId/install', (c) => guarded(c, 'POST /plugins/:pluginId/install', async () => {
  const { tenantId, identityId } = c.get('tenantCtx');
  const id = c.req.param('pluginId') ?? '';
  if (!OFFICIAL.has(id)) throw new PluginError('There is no plugin with this name', 404);
  const i = await installPlugin(tenantId, identityId, id);
  return c.json({ plugin: describe(i, i) }, 201);
}));

pluginsRouter.put('/:pluginId', zValidator('json', z.object({
  values: z.record(z.string(), z.string().max(5000)).default({}), enabled: z.boolean().optional(),
})), (c) => guarded(c, 'PUT /plugins/:pluginId', async () => {
  const { values, enabled } = c.req.valid('json');
  const i = await saveSettings(c.get('tenantCtx').tenantId, c.req.param('pluginId') ?? '', values, enabled);
  return c.json({ plugin: describe(i, i) });
}));

pluginsRouter.post('/:pluginId/connect', (c) => guarded(c, 'POST /plugins/:pluginId/connect', async () => {
  const { tenantId, identityId } = c.get('tenantCtx');
  return c.json({ url: await signInUrl(tenantId, identityId, c.req.param('pluginId') ?? '') });
}));

pluginsRouter.post('/:pluginId/disconnect', (c) => guarded(c, 'POST /plugins/:pluginId/disconnect', async () => {
  const i = await disconnect(c.get('tenantCtx').tenantId, c.req.param('pluginId') ?? '');
  return c.json({ plugin: describe(i, i) });
}));

pluginsRouter.get('/:pluginId/runs', (c) => guarded(c, 'GET /plugins/:pluginId/runs', async () =>
  c.json({ runs: await listRuns(c.get('tenantCtx').tenantId, c.req.param('pluginId') ?? '') })));

pluginsRouter.delete('/:pluginId', (c) => guarded(c, 'DELETE /plugins/:pluginId', async () => {
  if (!(await uninstallPlugin(c.get('tenantCtx').tenantId, c.req.param('pluginId') ?? ''))) throw new PluginError('This plugin is not installed', 404);
  return c.json({ success: true });
}));

/** Public: POST /hooks/plugins/:key. The key picks the install, the signature proves the sender. */
export const pluginHooksRouter = new Hono();

pluginHooksRouter.post('/:key', async (c) => {
  const i = await installByHookKey(c.req.param('key'));
  const inbound = i?.manifest.inbound;
  if (!i || !inbound) return c.json({ error: 'Not found' }, 404);
  const body = await c.req.text();
  if (body.length > 2_000_000) return c.json({ error: 'Too large' }, 413);
  const header = (name: string) => c.req.header(name);
  if (!verifyInbound(inbound.signature, i.secrets[inbound.secretKey] ?? '', header, body)) return c.json({ error: 'Invalid signature' }, 401);
  const call = readInbound(inbound.signature, header, body);
  if (!call) return c.json({ error: 'Invalid body' }, 400);
  return c.json({ received: true, handled: await queueInbound(i, call) });
});
