import './load-env.js';
import { serve } from '@hono/node-server';
import { Hono } from 'hono';
import { logger } from 'hono/logger';
import { secureHeaders } from 'hono/secure-headers';
import { healthRouter } from './routes/health.js';
import { channelsRouter } from './routes/channels.js';
import { configRouter } from './routes/config.js';
import { entitiesRouter } from './routes/entities.js';
import { tenantsRouter } from './routes/tenants.js';
import { magicLinksRouter } from './routes/magic-links.js';
import { crmRouter } from './routes/crm.js';
import { supportRouter } from './routes/support.js';
import { financeRouter } from './routes/finance.js';
import { hrRouter } from './routes/hr.js';
import { inventoryRouter } from './routes/inventory.js';
import { workflowsRouter } from './routes/workflows.js';
import { pluginHooksRouter, pluginsRouter } from './routes/plugins.js';
import { integrationsRouter } from './routes/integrations.js';
import { auditRouter } from './routes/audit.js';
import { webhooksRouter } from './routes/webhooks.js';
import { apiKeysRouter } from './routes/api-keys.js';
import { purchasingRouter } from './routes/purchasing.js';
import { grnRouter } from './routes/grn.js';
import { salesRouter } from './routes/sales.js';
import { notificationsRouter } from './routes/notifications.js';
import { notificationChannelsRouter } from './routes/notification-channels.js';
import { projectsRouter } from './routes/projects.js';
import { reportsRouter } from './routes/reports.js';
import { expensesRouter } from './routes/expenses.js';
import { approvalChainsRouter } from './routes/approval-chains.js';
import { approvalRequestsRouter } from './routes/approval-requests.js';
import { budgetsRouter } from './routes/budgets.js';
import { timeRouter } from './routes/time.js';
import { timeTrackingRouter } from './routes/time-tracking.js';
import { crmTablesRouter } from './routes/crm-tables.js';
import { crmIntelRouter, publicFormsRouter } from './routes/crm-intel.js';
import { payrollRouter } from './routes/payroll.js';
import { aiRouter } from './routes/ai.js';
import { analyticsRouter } from './routes/analytics.js';
import { usersRouter } from './routes/users.js';
import { rolesRouter } from './routes/roles.js';
import { attachmentsRouter } from './routes/attachments.js';
import { importExportRouter } from './routes/import-export.js';
import { dashboardRouter } from './routes/dashboard.js';
import { currenciesRouter } from './routes/currencies.js';
import { customFieldsRouter } from './routes/custom-fields.js';
import { recurringInvoicesRouter } from './routes/recurring-invoices.js';
import { invoiceEmailRouter } from './routes/invoice-email.js';
import { searchRouter } from './routes/search.js';
import { documentTemplatesRouter } from './routes/document-templates.js';
import { assetsRouter } from './routes/assets.js';
import { dataPrivacyRouter } from './routes/data-privacy.js';
import { payrollRunsRouter } from './routes/payroll-runs.js';
import { contractsRouter } from './routes/contracts.js';
import { vendorsRouter } from './routes/vendors.js';
import { serviceDeskRouter } from './routes/service-desk.js';
import { knowledgeBaseRouter } from './routes/knowledge-base.js';
import { portalRouter } from './routes/portal.js';
import { portalMgmtRouter } from './routes/portal-mgmt.js';
import { lmsRouter } from './routes/lms.js';
import { eventsRouter } from './routes/events.js';
import { sseRouter } from './routes/sse.js';
import { roomsRouter } from './routes/rooms.js';
import { facilitiesRouter } from './routes/facilities.js';
import { productCatalogRouter } from './routes/product-catalog.js';
import { tenantSettingsRouter } from './routes/tenant-settings.js';
import { taxRatesRouter } from './routes/tax-rates.js';
import { emailLogRouter } from './routes/email-log.js';
import { channelHooksRouter } from './routes/channel-hooks.js';
import { stripeWebhookRouter } from './routes/stripe-webhook.js';
import { setupRouter } from './routes/setup.js';
import { jobQueuesRouter } from './routes/job-queues.js';
import { registerEmailWorker } from './workers/email-worker.js';
import { startRecurringInvoiceJob } from './jobs/recurring-invoices.job.js';
import { serveStatic } from '@hono/node-server/serve-static';
import { standardLimit, aiLimit, authLimit } from './lib/rate-limiters.js';
import { tenantContext } from './middleware/tenant-context.js';
import { requireSession } from './middleware/session.js';
import { enforceRoutePolicy } from './middleware/rbac.js';
import { authRouter } from './routes/auth.js';
import { rateLimit, inMemoryRateLimit } from './middleware/rate-limit.js';
import { docsRouter } from './routes/docs.js';
import {
  sharedDb,
  sharedLlm,
  sharedAuditService,
  sharedMagicLinkService,
  sharedQueueService,
  sharedRedis,
} from './shared.js';
import { connectAgentToApi } from './lib/agent.js';
import { startAllSlackSockets, stopAllSlackSockets } from './lib/slack-socket.js';
import { workflowHooksRouter } from './routes/workflow-hooks.js';
import { registerWorkflowWorker } from './workers/workflow-worker.js';
import { registerPluginWorker } from './workers/plugin-worker.js';
import { registerChannelWorkers } from './workers/channel-worker.js';
import { registerEnrichmentWorker } from './workers/enrichment-worker.js';
import { registerAnomalyWorker } from './workers/anomaly-worker.js';
import { registerCampaignWorker } from './workers/campaign-worker.js';
import { registerSubscriptionWorker } from './workers/subscription-worker.js';
import { registerSequenceWorker } from './workers/sequence-worker.js';
import { crmSequencesRouter } from './routes/crm-sequences.js';
import { crmAiRouter } from './routes/crm-ai.js';
import { connectionsRouter } from './routes/connections.js';
import { crmCallsRouter, voiceHooksRouter } from './routes/crm-calls.js';
import { crmChatRouter, publicChatRouter } from './routes/crm-chat.js';
import { crmCampaignsRouter } from './routes/crm-campaigns.js';
import { crmSurveysRouter, publicMailRouter } from './routes/crm-surveys.js';
import { crmSubscriptionsRouter } from './routes/crm-subscriptions.js';
import { crmMailboxRouter } from './routes/crm-mailbox.js';
import { crmQuotaRouter } from './routes/crm-quota.js';
import { crmQuotesRouter, publicQuotesRouter } from './routes/crm-quotes.js';
import { crmSchedulerRouter, publicBookingRouter, trackingRouter } from './routes/crm-scheduler.js';

// ── App setup ─────────────────────────────────────────────────
const app = new Hono();
app.use('*', logger());
// Public web-to-lead forms are embedded on customer websites (iframe or fetch),
// so they need any-origin CORS and must be frameable. Registered before
// secureHeaders so this runs after it and can relax its frame headers.
app.use('/forms/*', async (c, next) => {
  if (c.req.method === 'OPTIONS') {
    return new Response(null, {
      status: 204,
      headers: {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type',
      },
    });
  }
  await next();
  c.res.headers.delete('X-Frame-Options');
  c.res.headers.set('Content-Security-Policy', "frame-ancestors *");
  c.res.headers.set('Access-Control-Allow-Origin', '*');
  c.res.headers.delete('Access-Control-Allow-Credentials');
});
// The website chat is a script and a frame on the company's own site. Which sites may show it is set by its router.
app.use('/chat/*', async (c, next) => {
  await next();
  c.res.headers.delete('X-Frame-Options');
  c.res.headers.set('Cross-Origin-Resource-Policy', 'cross-origin');
});
app.use('*', secureHeaders());

// CORS — allow same-origin and localhost dev origins
app.use('*', async (c, next) => {
  const origin = c.req.header('Origin') ?? '';
  const allowed =
    origin === '' ||
    origin.startsWith('http://localhost:') ||
    origin.startsWith('https://localhost:') ||
    (process.env['CORS_ORIGIN'] ? origin === process.env['CORS_ORIGIN'] : false);
  if (c.req.method === 'OPTIONS') {
    return new Response(null, {
      status: 204,
      headers: {
        'Access-Control-Allow-Origin': allowed ? origin : '',
        'Access-Control-Allow-Methods': 'GET,POST,PUT,PATCH,DELETE,OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type,Authorization,X-Veska-Tenant-Id,X-Veska-Identity-Id,x-tenant-id',
        'Access-Control-Max-Age': '86400',
      },
    });
  }
  await next();
  if (allowed && origin) {
    c.res.headers.set('Access-Control-Allow-Origin', origin);
    c.res.headers.set('Access-Control-Allow-Credentials', 'true');
  }
});

// Local file storage — serve uploaded files when not using cloud storage
if (!process.env['AWS_S3_BUCKET']) {
  const uploadRoot = process.env['UPLOAD_DIR'] ?? './uploads';
  app.use('/uploads/*', serveStatic({ root: uploadRoot }));
}

// Auth routes — no tenant middleware; apply strict rate limiting
// Attempts are limited, not page loads: the admin app reads /auth/setup and /auth/sessions for everyone.
app.use('/auth/*', (c, next) => (c.req.method === 'GET' ? next() : authLimit(c, next)));
app.route('/auth', authRouter);

// Public routes
app.route('/health', healthRouter);
app.route('/api/v1/tenants', tenantsRouter);
// OpenAPI docs — public, no auth required
app.route('/', docsRouter);
app.route('/ml', magicLinksRouter);
app.route('/portal', portalRouter);

// Public web-to-lead forms: GET renders an embeddable form, POST captures a lead.
// Identified by an unguessable form key; rate limited per client IP.
app.use('/forms/*', inMemoryRateLimit({ windowMs: 60_000, max: 20 }));
app.route('/forms/q', publicQuotesRouter);
app.route('/forms/book', publicBookingRouter);
app.route('/forms', publicFormsRouter);

// Website chat: the script and window for a company's own site. Sending has a stricter limit in the router.
app.use('/chat/*', inMemoryRateLimit({ windowMs: 60_000, max: 120 }));
app.route('/chat', publicChatRouter);

// Email open/click tracking. Higher limit: mail-client image proxies fetch in bursts.
app.use('/track/*', inMemoryRateLimit({ windowMs: 60_000, max: 600 }));
app.route('/track', trackingRouter);

// Survey and unsubscribe pages behind the links in emails. Mail providers unsubscribe many people from one address.
app.use('/m/*', inMemoryRateLimit({ windowMs: 60_000, max: 600 }));
app.route('/m', publicMailRouter);

// Chat channel webhooks: one secret address per connection, checked against the provider's signature.
app.use('/hooks/*', inMemoryRateLimit({ windowMs: 60_000, max: 600 }));
app.route('/hooks/channels', channelHooksRouter);
app.route('/hooks/voice', voiceHooksRouter);
app.route('/hooks/plugins', pluginHooksRouter);
app.route('/hooks/workflows', workflowHooksRouter);

// Stripe webhook — authenticated by Stripe signature, NOT Bearer tokens.
// Must be mounted BEFORE the requireSession() middleware.
app.route('/webhooks/stripe', stripeWebhookRouter);

// Magic link creation (POST) is also available as a session-protected API route
// via the api sub-app below (/api/v1 → magic-links).
// The /ml prefix is kept for token verification (public, no auth required).

// Tenant-scoped API routes
const api = new Hono();
// All /api/v1/* routes require a valid session (Bearer token)
api.use('*', requireSession());
api.use('*', tenantContext);
api.use('*', rateLimit(sharedRedis, { windowMs: 60_000, max: 120 }));
// Sliding-window rate limiters (package: @veska/rate-limit)
api.use('*', standardLimit);
api.use('/ai/*', aiLimit);
// Per-route in-memory limits (belt-and-suspenders on top of Redis limits)
api.use('/conversations/*', inMemoryRateLimit({
  windowMs: 60_000,
  max: 20,
  keyFn: (c) => c.get('tenantCtx')?.identityId ?? c.req.header('x-forwarded-for') ?? 'unknown',
}));
api.use('/import-export/*', inMemoryRateLimit({ windowMs: 60_000, max: 10 }));
// Permission checks for every module (see lib/permissions.ts for the policy)
api.use('*', enforceRoutePolicy);
api.route('/config', configRouter);
api.route('/entities', entitiesRouter);
api.route('/channels', channelsRouter);
api.route('/crm', crmRouter);
api.route('/support', supportRouter);
api.route('/finance', financeRouter);
api.route('/hr', hrRouter);
api.route('/inventory', inventoryRouter);
api.route('/purchasing', purchasingRouter);
api.route('/grn', grnRouter);
api.route('/projects', projectsRouter);
api.route('/expenses', expensesRouter);
api.route('/budgets', budgetsRouter);
api.route('/time', timeRouter);
api.route('/time-tracking', timeTrackingRouter);
api.route('/crm-tables', crmTablesRouter);
api.route('/crm-intel', crmIntelRouter);
api.route('/crm-sequences', crmSequencesRouter);
api.route('/crm-quotes', crmQuotesRouter);
api.route('/crm-scheduler', crmSchedulerRouter);
api.route('/crm-ai', crmAiRouter);
api.route('/crm-mailbox', crmMailboxRouter);
api.route('/connections', connectionsRouter);
api.route('/crm-subscriptions', crmSubscriptionsRouter);
api.route('/crm-campaigns', crmCampaignsRouter);
api.route('/crm-surveys', crmSurveysRouter);
api.route('/crm-calls', crmCallsRouter);
api.route('/crm-chat', crmChatRouter);
api.route('/crm-quota', crmQuotaRouter);
api.route('/payroll', payrollRouter);
api.route('/payroll-runs', payrollRunsRouter);
api.route('/contracts', contractsRouter);
api.route('/vendors', vendorsRouter);
api.route('/service-desk', serviceDeskRouter);
api.route('/kb', knowledgeBaseRouter);
api.route('/portal-mgmt', portalMgmtRouter);
api.route('/lms', lmsRouter);
api.route('/events', eventsRouter);
api.route('/rooms', roomsRouter);
api.route('/facilities', facilitiesRouter);
api.route('/tenant-settings', tenantSettingsRouter);
api.route('/tax-rates', taxRatesRouter);
api.route('/email-log', emailLogRouter);
api.route('/catalog', productCatalogRouter);
api.route('/ai', aiRouter);
api.route('/analytics', analyticsRouter);
api.route('/sales', salesRouter);
api.route('/notifications', notificationsRouter);
api.route('/reports', reportsRouter);
api.use('/search/*', standardLimit);
api.route('/search', searchRouter);
api.route('/document-templates', documentTemplatesRouter);
api.route('/assets', assetsRouter);
api.route('/workflows', workflowsRouter);
api.route('/plugins', pluginsRouter);
api.route('/integrations', integrationsRouter);
api.route('/privacy', dataPrivacyRouter);
api.route('/audit', auditRouter);
api.route('/webhooks', webhooksRouter);
api.route('/api-keys', apiKeysRouter);
api.route('/magic-links', magicLinksRouter);
api.route('/setup', setupRouter);
api.route('/job-queues', jobQueuesRouter);
api.route('/users', usersRouter);
api.route('/roles', rolesRouter);
api.route('/notification-channels', notificationChannelsRouter);
api.route('/attachments', attachmentsRouter);
api.route('/import-export', importExportRouter);
api.route('/approval-chains', approvalChainsRouter);
api.route('/approval-requests', approvalRequestsRouter);
api.route('/dashboard', dashboardRouter);
api.route('/currencies', currenciesRouter);
api.route('/custom-fields', customFieldsRouter);
api.route('/recurring-invoices', recurringInvoicesRouter);
api.route('/invoices/email', invoiceEmailRouter);
api.route('/sse', sseRouter);
app.route('/api/v1', api);

// The agent acts through this API, so it gets the same permission checks as the dashboard.
connectAgentToApi((request) => app.fetch(request));

// ── Queue workers ─────────────────────────────────────────────
registerChannelWorkers(sharedQueueService);
void startAllSlackSockets().catch((err) => console.error('[slack] startup failed:', err));

// Workflows: events, schedules and runs
registerWorkflowWorker(sharedQueueService);
registerPluginWorker(sharedQueueService);

// AI entity enrichment worker
registerEnrichmentWorker(sharedQueueService, sharedDb, sharedLlm, sharedAuditService);

// AI anomaly detection worker (repeatable, every 6 hours)
registerAnomalyWorker(sharedQueueService, sharedDb, sharedLlm);

// Email delivery worker (portal invites, invoice reminders)
registerEmailWorker(sharedQueueService);

// Sales sequences: run due steps every 5 minutes
registerSequenceWorker(sharedQueueService);
registerCampaignWorker(sharedQueueService);
registerSubscriptionWorker(sharedQueueService);

// Recurring invoice scheduler (runs every hour)
startRecurringInvoiceJob(sharedDb);

// ── Graceful shutdown ─────────────────────────────────────────
const shutdown = async () => {
  console.log('Shutting down…');
  await stopAllSlackSockets();
  await sharedQueueService.close();
  await sharedRedis.quit();
  process.exit(0);
};
process.on('SIGTERM', () => { void shutdown(); });
process.on('SIGINT', () => { void shutdown(); });

// ── Start server ──────────────────────────────────────────────
const port = parseInt(process.env['PORT'] ?? '3001', 10);

serve({ fetch: app.fetch, port }, (info) => {
  console.log(`Veska API running on http://localhost:${info.port}`);
});

export default app;
