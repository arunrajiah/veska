// CRM API (/api/v1/crm): leads, contacts, companies, deals and the pipeline,
// stored in the real CRM tables (crmContacts, crmCompanies, crmDeals,
// dealStages) shared with /crm-tables and /crm-intel.
//
// Responses keep the record envelope the admin UI and AI tools were built on,
// { id, data: {...snake_case fields}, createdAt, updatedAt }, and inputs accept
// both snake_case and camelCase keys. Leads are contacts whose lifecycleStage
// is 'lead'; qualifying one promotes it to a contact and opens a deal.

import { Hono, type Context } from 'hono';
import { sql } from 'drizzle-orm';
import { schema } from '@veska/core';
import { FORECAST_CATEGORIES } from '../lib/crm-intelligence.js';
import { sharedDb, sharedQueueService } from '../shared.js';
import type { TenantContext } from '../middleware/tenant-context.js';
import { handleRouteError } from '../lib/api-error.js';
import { autoAssign } from '../lib/assign-runner.js';

export const crmRouter = new Hono<{ Variables: TenantContext }>();

type Row = Record<string, unknown>;
type C = Context<{ Variables: TenantContext }>;
const rowsOf = (r: unknown): Row[] => ((r as { rows?: Row[] }).rows ?? (r as Row[])) ?? [];

export const LEGACY_STAGES = [
  { slug: 'prospecting', name: 'Prospecting', probability: 10, color: '#94a3b8' },
  { slug: 'qualification', name: 'Qualification', probability: 25, color: '#60a5fa' },
  { slug: 'proposal', name: 'Proposal', probability: 50, color: '#818cf8' },
  { slug: 'negotiation', name: 'Negotiation', probability: 75, color: '#f59e0b' },
  { slug: 'closed_won', name: 'Closed won', probability: 100, color: '#22c55e' },
  { slug: 'closed_lost', name: 'Closed lost', probability: 0, color: '#ef4444' },
] as const;

export const LEAD_STATUSES = ['new', 'contacted', 'qualified', 'unqualified', 'lost'] as const;

export const slugify = (s: unknown) =>
  String(s ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** First defined value among several key spellings (snake_case and camelCase). */
function pick(b: Row, ...keys: string[]): unknown {
  for (const k of keys) if (b[k] !== undefined) return b[k];
  return undefined;
}
const str = (v: unknown): string | null | undefined =>
  v === undefined ? undefined : v === null || v === '' ? null : String(v).trim();
const numOrNull = (v: unknown): number | null | undefined => {
  if (v === undefined) return undefined;
  if (v === null || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

function paging(c: C) {
  const limit = Math.min(Math.max(Number(c.req.query('limit') ?? 50) || 50, 1), 200);
  const offset = Math.max(Number(c.req.query('offset') ?? 0) || 0, 0);
  const q = c.req.query('q') ?? c.req.query('search') ?? null;
  return { limit, offset, q: q || null };
}

async function readBody(c: C): Promise<Row> {
  try {
    const b = await c.req.json<Row>();
    return b && typeof b === 'object' ? b : {};
  } catch {
    return {};
  }
}

async function triggerWorkflow(tenantId: string, workflowName: string, context: Row) {
  try {
    await (sharedQueueService.enqueue as (n: string, p: Row) => Promise<unknown>)('workflow.trigger', {
      tenantId,
      workflowName,
      context,
    });
  } catch {
    // best effort
  }
}

// ── Record envelopes ──────────────────────────────────────────

const iso = (v: unknown) => (v instanceof Date ? v.toISOString() : v ?? null);
const dateOnly = (v: unknown) => {
  if (v == null) return null;
  const s = v instanceof Date ? v.toISOString() : String(v);
  return s.slice(0, 10);
};

export function contactRecord(r: Row) {
  const name = String(r['name'] ?? '');
  const [first, ...rest] = name.split(/\s+/);
  return {
    id: r['id'],
    createdAt: iso(r['createdAt']),
    updatedAt: iso(r['updatedAt']),
    data: {
      name,
      first_name: first ?? '',
      last_name: rest.join(' '),
      email: r['email'] ?? null,
      phone: r['phone'] ?? null,
      company: r['company'] ?? r['companyName'] ?? null,
      company_id: r['companyId'] ?? null,
      title: r['title'] ?? null,
      notes: r['notes'] ?? null,
      tags: r['tags'] ?? [],
      source: r['source'] ?? null,
      status: r['leadStatus'] ?? 'new',
      lifecycle_stage: r['lifecycleStage'] ?? 'contact',
      score: r['score'] ?? null,
      score_grade: r['scoreGrade'] ?? null,
      do_not_contact: r['doNotContact'] ?? false,
      country: r['country'] ?? null,
      region: r['region'] ?? null,
      assigned_to: r['ownerId'] ?? null,
      last_contacted: iso(r['lastContacted']),
    },
  };
}

export function companyRecord(r: Row) {
  return {
    id: r['id'],
    createdAt: iso(r['createdAt']),
    updatedAt: iso(r['updatedAt']),
    data: {
      name: r['name'],
      domain: r['domain'] ?? null,
      website: r['website'] ?? null,
      industry: r['industry'] ?? null,
      employee_count: r['employeeCount'] ?? null,
      size: r['employeeCount'] ?? null,
      revenue: r['revenue'] != null ? Number(r['revenue']) : null,
      phone: r['phone'] ?? null,
      address: r['address'] ?? null,
      city: r['city'] ?? null,
      country: r['country'] ?? null,
      tags: r['tags'] ?? [],
      notes: r['notes'] ?? null,
      assigned_to: r['ownerId'] ?? null,
      price_list_id: r['priceListId'] ?? null,
      contact_count: Number(r['contactCount'] ?? 0),
      deal_count: Number(r['dealCount'] ?? 0),
      open_pipeline: Number(r['openPipeline'] ?? 0),
    },
  };
}

export function dealRecord(r: Row) {
  const status = String(r['status'] ?? 'open');
  const stageName = r['stageName'] as string | null | undefined;
  const stage = status === 'won' ? 'closed_won' : status === 'lost' ? 'closed_lost' : slugify(stageName) || 'prospecting';
  return {
    id: r['id'],
    createdAt: iso(r['createdAt']),
    updatedAt: iso(r['updatedAt']),
    data: {
      name: r['title'],
      value: Number(r['value'] ?? 0),
      currency: r['currency'] ?? 'USD',
      stage,
      stage_id: r['stageId'] ?? null,
      stage_name: stageName ?? null,
      probability: r['probability'] != null ? Number(r['probability']) : r['stageProbability'] != null ? Number(r['stageProbability']) : null,
      status,
      close_date: dateOnly(r['expectedCloseDate']),
      contact_id: r['contactId'] ?? null,
      contact_name: r['contactName'] ?? null,
      company_id: r['companyId'] ?? null,
      company_name: r['companyName'] ?? null,
      pipeline_id: r['pipelineId'] ?? null,
      assigned_to: r['ownerId'] ?? null,
      notes: r['notes'] ?? null,
      lost_reason: r['lostReason'] ?? null,
      forecast_category: r['forecastCategory'] ?? null,
    },
  };
}

// ── Shared queries ────────────────────────────────────────────

const CONTACT_SELECT = sql`
  SELECT ct.*, co.name AS "companyName",
    (SELECT max(a."createdAt") FROM "crmActivities" a WHERE a."contactId" = ct.id AND a.type <> 'stage_change') AS "lastContacted"
  FROM "crmContacts" ct
  LEFT JOIN "crmCompanies" co ON co.id = ct."companyId"
`;

const DEAL_SELECT = sql`
  SELECT d.*, s.name AS "stageName", s.probability AS "stageProbability",
    ct.name AS "contactName", COALESCE(co.name, ct.company) AS "companyName"
  FROM "crmDeals" d
  LEFT JOIN "dealStages" s ON s.id = d."stageId"
  LEFT JOIN "crmContacts" ct ON ct.id = d."contactId"
  LEFT JOIN "crmCompanies" co ON co.id = d."companyId"
`;

async function getContact(tenantId: string, id: string) {
  return rowsOf(await sharedDb.execute(sql`${CONTACT_SELECT} WHERE ct."tenantId" = ${tenantId} AND ct.id = ${id}`))[0];
}

async function getDeal(tenantId: string, id: string) {
  return rowsOf(await sharedDb.execute(sql`${DEAL_SELECT} WHERE d."tenantId" = ${tenantId} AND d.id = ${id}`))[0];
}

/** Ensure the tenant has stages; create the legacy six if it has none. */
async function ensureStages(tenantId: string) {
  let stages = rowsOf(await sharedDb.execute(sql`
    SELECT s.* FROM "dealStages" s LEFT JOIN "crmPipelines" p ON p.id = s."pipelineId"
    WHERE s."tenantId" = ${tenantId}
    ORDER BY p."isDefault" DESC NULLS FIRST, s."pipelineId" NULLS FIRST, s."order"
  `));
  if (!stages.length) {
    stages = rowsOf(await sharedDb.execute(sql`
      INSERT INTO "dealStages" ("tenantId", name, "order", probability, color)
      SELECT ${tenantId}, x->>'name', (ord - 1)::int, (x->>'probability')::int, x->>'color'
      FROM jsonb_array_elements(${JSON.stringify(LEGACY_STAGES)}::jsonb) WITH ORDINALITY AS t(x, ord)
      RETURNING *
    `));
  }
  return stages;
}

/** Resolve a stage given as an id, a slug ('closed_won') or a display name. */
async function resolveStage(tenantId: string, input: unknown) {
  if (input == null || input === '') return undefined;
  const stages = await ensureStages(tenantId);
  const s = String(input);
  const hit = stages.find((x) => x['id'] === s) ?? stages.find((x) => slugify(x['name']) === slugify(s));
  if (hit) return { id: String(hit['id']), slug: slugify(hit['name']), pipelineId: (hit['pipelineId'] as string | null) ?? null };
  if (s === 'closed_won' || s === 'closed_lost') return { id: null, slug: s, pipelineId: null };
  return null;
}

async function companyIdFor(tenantId: string, b: Row): Promise<string | null | undefined> {
  const id = str(pick(b, 'company_id', 'companyId'));
  if (id !== undefined) return id;
  return undefined;
}

// ── Leads ─────────────────────────────────────────────────────

async function listContacts(c: C, lifecycle: 'lead' | 'contact') {
  const { tenantId } = c.get('tenantCtx');
  const { limit, offset, q } = paging(c);
  const status = c.req.query('status') ?? null;
  const owner = c.req.query('assigned_to') ?? c.req.query('ownerId') ?? null;
  const companyId = c.req.query('companyId') ?? c.req.query('company_id') ?? null;
  const like = q ? `%${q}%` : null;
  const result = await sharedDb.execute(sql`${CONTACT_SELECT}
    WHERE ct."tenantId" = ${tenantId}
      AND ${lifecycle === 'lead' ? sql`ct."lifecycleStage" = 'lead'` : sql`ct."lifecycleStage" <> 'lead'`}
      AND (${status}::text IS NULL OR ct."leadStatus" = ${status})
      AND (${owner}::text IS NULL OR ct."ownerId" = ${owner})
      AND (${companyId}::text IS NULL OR ct."companyId" = ${companyId})
      AND (${like}::text IS NULL OR ct.name ILIKE ${like} OR ct.email ILIKE ${like} OR ct.company ILIKE ${like} OR co.name ILIKE ${like})
    ORDER BY ct."createdAt" DESC
    LIMIT ${limit} OFFSET ${offset}
  `);
  return c.json(rowsOf(result).map(contactRecord));
}

function contactFields(b: Row) {
  const first = str(pick(b, 'first_name', 'firstName'));
  const last = str(pick(b, 'last_name', 'lastName'));
  let name = str(pick(b, 'name'));
  if (name === undefined && (first !== undefined || last !== undefined)) {
    name = [first, last].filter(Boolean).join(' ') || null;
  }
  const status = str(pick(b, 'status', 'leadStatus'));
  return {
    name,
    email: str(pick(b, 'email'))?.toLowerCase() ?? str(pick(b, 'email')),
    phone: str(pick(b, 'phone')),
    company: str(pick(b, 'company', 'company_name', 'companyName')),
    title: str(pick(b, 'title', 'job_title', 'jobTitle')),
    notes: str(pick(b, 'notes')),
    source: str(pick(b, 'source')),
    ownerId: str(pick(b, 'assigned_to', 'assignedTo', 'ownerId', 'owner_id')),
    tags: pick(b, 'tags') as unknown[] | undefined,
    leadStatus: status,
    doNotContact: pick(b, 'do_not_contact', 'doNotContact') as boolean | undefined,
    country: str(pick(b, 'country')),
    region: str(pick(b, 'region')),
  };
}

function validateContact(f: ReturnType<typeof contactFields>, creating: boolean): string | null {
  if (creating && !f.name && !f.email) return 'name is required';
  if (f.email && !EMAIL_RE.test(f.email)) return 'email is invalid';
  if (f.leadStatus && !(LEAD_STATUSES as readonly string[]).includes(f.leadStatus)) {
    return `status must be one of ${LEAD_STATUSES.join(', ')}`;
  }
  if (f.tags !== undefined && !Array.isArray(f.tags)) return 'tags must be an array';
  return null;
}

async function createContact(c: C, lifecycle: 'lead' | 'contact') {
  const { tenantId } = c.get('tenantCtx');
  const b = await readBody(c);
  const f = contactFields(b);
  const err = validateContact(f, true);
  if (err) return c.json({ error: err }, 400);
  const companyId = (await companyIdFor(tenantId, b)) ?? null;
  const row = rowsOf(await sharedDb.execute(sql`
    INSERT INTO "crmContacts" ("tenantId", name, email, phone, company, "companyId", title, notes, source, "ownerId", tags, "lifecycleStage", "leadStatus", country, region)
    VALUES (${tenantId}, ${f.name ?? f.email!}, ${f.email ?? null}, ${f.phone ?? null},
      COALESCE(${f.company ?? null}, (SELECT name FROM "crmCompanies" WHERE id = ${companyId} AND "tenantId" = ${tenantId})),
      (SELECT id FROM "crmCompanies" WHERE id = ${companyId} AND "tenantId" = ${tenantId}),
      ${f.title ?? null}, ${f.notes ?? null}, ${f.source ?? null}, ${f.ownerId ?? null},
      ${JSON.stringify(f.tags ?? [])}::jsonb, ${lifecycle}, ${f.leadStatus ?? 'new'}, ${f.country ?? null}, ${f.region ?? null})
    RETURNING id
  `))[0]!;
  // No owner given: route it through the tenant's assignment rules (territories).
  if (!f.ownerId) await autoAssign(tenantId, String(row['id']));
  if (lifecycle === 'lead') await triggerWorkflow(tenantId, 'lead_created', { leadId: row['id'] });
  return c.json(contactRecord((await getContact(tenantId, String(row['id'])))!), 201);
}

async function updateContact(c: C, lifecycle: 'lead' | 'contact' | null) {
  const { tenantId } = c.get('tenantCtx');
  const id = c.req.param('id')!;
  const b = await readBody(c);
  const f = contactFields(b);
  const err = validateContact(f, false);
  if (err) return c.json({ error: err }, 400);
  const companyId = await companyIdFor(tenantId, b);
  const lc = str(pick(b, 'lifecycle_stage', 'lifecycleStage'));
  const result = await sharedDb.execute(sql`
    UPDATE "crmContacts" SET
      name = COALESCE(${f.name ?? null}, name),
      email = CASE WHEN ${f.email !== undefined} THEN ${f.email ?? null} ELSE email END,
      phone = CASE WHEN ${f.phone !== undefined} THEN ${f.phone ?? null} ELSE phone END,
      company = CASE WHEN ${f.company !== undefined} THEN ${f.company ?? null} ELSE company END,
      "companyId" = CASE WHEN ${companyId !== undefined}
        THEN (SELECT id FROM "crmCompanies" WHERE id = ${companyId ?? null} AND "tenantId" = ${tenantId}) ELSE "companyId" END,
      title = CASE WHEN ${f.title !== undefined} THEN ${f.title ?? null} ELSE title END,
      notes = CASE WHEN ${f.notes !== undefined} THEN ${f.notes ?? null} ELSE notes END,
      source = CASE WHEN ${f.source !== undefined} THEN ${f.source ?? null} ELSE source END,
      "ownerId" = CASE WHEN ${f.ownerId !== undefined} THEN ${f.ownerId ?? null} ELSE "ownerId" END,
      tags = COALESCE(${f.tags ? JSON.stringify(f.tags) : null}::jsonb, tags),
      "leadStatus" = COALESCE(${f.leadStatus ?? null}, "leadStatus"),
      "lifecycleStage" = COALESCE(${lc ?? null}, "lifecycleStage"),
      country = CASE WHEN ${f.country !== undefined} THEN ${f.country ?? null} ELSE country END,
      region = CASE WHEN ${f.region !== undefined} THEN ${f.region ?? null} ELSE region END,
      "doNotContact" = COALESCE(${typeof f.doNotContact === 'boolean' ? f.doNotContact : null}::boolean, "doNotContact"),
      "updatedAt" = now()
    WHERE id = ${id} AND "tenantId" = ${tenantId}
      AND ${lifecycle === 'lead' ? sql`"lifecycleStage" = 'lead'` : sql`true`}
    RETURNING id
  `);
  if (!rowsOf(result)[0]) return c.json({ error: 'Not found' }, 404);
  return c.json(contactRecord((await getContact(tenantId, id))!));
}

async function getOneContact(c: C, lifecycle: 'lead' | null) {
  const { tenantId } = c.get('tenantCtx');
  const row = await getContact(tenantId, c.req.param('id')!);
  if (!row || (lifecycle === 'lead' && row['lifecycleStage'] !== 'lead')) return c.json({ error: 'Not found' }, 404);
  return c.json(contactRecord(row));
}

async function deleteContact(c: C) {
  const { tenantId } = c.get('tenantCtx');
  const r = await sharedDb.execute(sql`
    DELETE FROM "crmContacts" WHERE id = ${c.req.param('id')!} AND "tenantId" = ${tenantId} RETURNING id
  `);
  if (!rowsOf(r)[0]) return c.json({ error: 'Not found' }, 404);
  return c.json({ ok: true });
}

const wrap = (label: string, fn: (c: C) => Promise<Response>) => async (c: C) => {
  try {
    return await fn(c);
  } catch (err) {
    return handleRouteError(c, err, label);
  }
};

crmRouter.get('/leads', wrap('GET /crm/leads', (c) => listContacts(c, 'lead')));
crmRouter.post('/leads', wrap('POST /crm/leads', (c) => createContact(c, 'lead')));
crmRouter.get('/leads/:id', wrap('GET /crm/leads/:id', (c) => getOneContact(c, 'lead')));
crmRouter.patch('/leads/:id', wrap('PATCH /crm/leads/:id', (c) => updateContact(c, 'lead')));
crmRouter.delete('/leads/:id', wrap('DELETE /crm/leads/:id', deleteContact));

crmRouter.patch('/leads/:id/qualify', wrap('PATCH /crm/leads/:id/qualify', async (c) => {
  const { tenantId, identityId } = c.get('tenantCtx');
  const id = c.req.param('id')!;
  const b = await readBody(c);
  const lead = await getContact(tenantId, id);
  if (!lead || lead['lifecycleStage'] !== 'lead') return c.json({ error: 'Lead not found' }, 404);
  const dealValue = numOrNull(pick(b, 'deal_value', 'dealValue', 'value')) ?? 0;
  const stage = (await resolveStage(tenantId, pick(b, 'stage', 'stageId', 'stage_id')))
    ?? (await resolveStage(tenantId, (await ensureStages(tenantId))[0]!['id']));

  await sharedDb.execute(sql`
    UPDATE "crmContacts" SET "lifecycleStage" = 'contact', "leadStatus" = 'qualified', "updatedAt" = now()
    WHERE id = ${id} AND "tenantId" = ${tenantId}
  `);
  const dealRow = rowsOf(await sharedDb.execute(sql`
    INSERT INTO "crmDeals" ("tenantId", title, value, "stageId", "pipelineId", "contactId", "companyId", "ownerId")
    VALUES (${tenantId}, ${String(lead['companyName'] ?? lead['company'] ?? lead['name'])}, ${dealValue},
      ${stage?.id ?? null}, ${stage?.pipelineId ?? null}, ${id}, ${(lead['companyId'] as string) ?? null}, ${(lead['ownerId'] as string) ?? null})
    RETURNING id
  `))[0]!;
  await sharedDb.execute(sql`
    INSERT INTO "crmActivities" ("tenantId", type, subject, "contactId", "dealId", "ownerId", "completedAt")
    VALUES (${tenantId}, 'stage_change', 'Lead qualified', ${id}, ${dealRow['id'] as string}, ${identityId}, now())
  `);
  await triggerWorkflow(tenantId, 'lead_qualified', { leadId: id, dealId: dealRow['id'] });
  return c.json({
    lead: contactRecord((await getContact(tenantId, id))!),
    deal: dealRecord((await getDeal(tenantId, String(dealRow['id'])))!),
  });
}));

// ── Contacts ──────────────────────────────────────────────────

crmRouter.get('/contacts', wrap('GET /crm/contacts', (c) => listContacts(c, 'contact')));
crmRouter.post('/contacts', wrap('POST /crm/contacts', (c) => createContact(c, 'contact')));
crmRouter.get('/contacts/:id', wrap('GET /crm/contacts/:id', (c) => getOneContact(c, null)));
crmRouter.patch('/contacts/:id', wrap('PATCH /crm/contacts/:id', (c) => updateContact(c, null)));
crmRouter.put('/contacts/:id', wrap('PUT /crm/contacts/:id', (c) => updateContact(c, null)));
crmRouter.delete('/contacts/:id', wrap('DELETE /crm/contacts/:id', deleteContact));

// ── Companies ─────────────────────────────────────────────────

const COMPANY_SELECT = sql`
  SELECT co.*,
    (SELECT count(*) FROM "crmContacts" ct WHERE ct."companyId" = co.id)::int AS "contactCount",
    (SELECT count(*) FROM "crmDeals" d WHERE d."companyId" = co.id)::int AS "dealCount",
    (SELECT COALESCE(sum(d.value), 0) FROM "crmDeals" d WHERE d."companyId" = co.id AND d.status = 'open')::float AS "openPipeline"
  FROM "crmCompanies" co
`;

function companyFields(b: Row) {
  const website = str(pick(b, 'website', 'url'));
  let domain = str(pick(b, 'domain'));
  if (domain === undefined && website) {
    try {
      domain = new URL(website.includes('://') ? website : `https://${website}`).hostname.replace(/^www\./, '');
    } catch {
      domain = undefined;
    }
  }
  return {
    name: str(pick(b, 'name')),
    website,
    domain,
    industry: str(pick(b, 'industry')),
    employeeCount: numOrNull(pick(b, 'employee_count', 'employeeCount', 'size')),
    revenue: numOrNull(pick(b, 'revenue', 'annual_revenue', 'annualRevenue')),
    phone: str(pick(b, 'phone')),
    address: str(pick(b, 'address')),
    city: str(pick(b, 'city')),
    country: str(pick(b, 'country')),
    notes: str(pick(b, 'notes')),
    ownerId: str(pick(b, 'assigned_to', 'assignedTo', 'ownerId')),
    tags: pick(b, 'tags') as unknown[] | undefined,
    priceListId: str(pick(b, 'price_list_id', 'priceListId')),
  };
}

crmRouter.get('/companies', wrap('GET /crm/companies', async (c) => {
  const { tenantId } = c.get('tenantCtx');
  const { limit, offset, q } = paging(c);
  const like = q ? `%${q}%` : null;
  const industry = c.req.query('industry') ?? null;
  const result = await sharedDb.execute(sql`${COMPANY_SELECT}
    WHERE co."tenantId" = ${tenantId}
      AND (${industry}::text IS NULL OR co.industry = ${industry})
      AND (${like}::text IS NULL OR co.name ILIKE ${like} OR co.domain ILIKE ${like})
    ORDER BY co.name ASC
    LIMIT ${limit} OFFSET ${offset}
  `);
  return c.json(rowsOf(result).map(companyRecord));
}));

crmRouter.post('/companies', wrap('POST /crm/companies', async (c) => {
  const { tenantId } = c.get('tenantCtx');
  const f = companyFields(await readBody(c));
  if (!f.name) return c.json({ error: 'name is required' }, 400);
  if (f.tags !== undefined && !Array.isArray(f.tags)) return c.json({ error: 'tags must be an array' }, 400);
  const row = rowsOf(await sharedDb.execute(sql`
    INSERT INTO "crmCompanies" ("tenantId", name, domain, website, industry, "employeeCount", revenue, phone, address, city, country, notes, "ownerId", tags)
    VALUES (${tenantId}, ${f.name}, ${f.domain ?? null}, ${f.website ?? null}, ${f.industry ?? null}, ${f.employeeCount ?? null},
      ${f.revenue ?? null}, ${f.phone ?? null}, ${f.address ?? null}, ${f.city ?? null}, ${f.country ?? null}, ${f.notes ?? null},
      ${f.ownerId ?? null}, ${JSON.stringify(f.tags ?? [])}::jsonb)
    RETURNING id
  `))[0]!;
  const full = rowsOf(await sharedDb.execute(sql`${COMPANY_SELECT} WHERE co.id = ${row['id'] as string}`))[0]!;
  return c.json(companyRecord(full), 201);
}));

crmRouter.get('/companies/:id', wrap('GET /crm/companies/:id', async (c) => {
  const { tenantId } = c.get('tenantCtx');
  const row = rowsOf(await sharedDb.execute(sql`${COMPANY_SELECT} WHERE co."tenantId" = ${tenantId} AND co.id = ${c.req.param('id')!}`))[0];
  if (!row) return c.json({ error: 'Not found' }, 404);
  return c.json(companyRecord(row));
}));

const updateCompany = wrap('PATCH /crm/companies/:id', async (c) => {
  const { tenantId } = c.get('tenantCtx');
  const id = c.req.param('id')!;
  const f = companyFields(await readBody(c));
  if (f.name === null) return c.json({ error: 'name cannot be empty' }, 400);
  const set = <T>(v: T | undefined) => v !== undefined;
  const result = await sharedDb.execute(sql`
    UPDATE "crmCompanies" SET
      name = COALESCE(${f.name ?? null}, name),
      domain = CASE WHEN ${set(f.domain)} THEN ${f.domain ?? null} ELSE domain END,
      website = CASE WHEN ${set(f.website)} THEN ${f.website ?? null} ELSE website END,
      industry = CASE WHEN ${set(f.industry)} THEN ${f.industry ?? null} ELSE industry END,
      "employeeCount" = CASE WHEN ${set(f.employeeCount)} THEN ${f.employeeCount ?? null}::int ELSE "employeeCount" END,
      revenue = CASE WHEN ${set(f.revenue)} THEN ${f.revenue ?? null}::numeric ELSE revenue END,
      phone = CASE WHEN ${set(f.phone)} THEN ${f.phone ?? null} ELSE phone END,
      address = CASE WHEN ${set(f.address)} THEN ${f.address ?? null} ELSE address END,
      city = CASE WHEN ${set(f.city)} THEN ${f.city ?? null} ELSE city END,
      country = CASE WHEN ${set(f.country)} THEN ${f.country ?? null} ELSE country END,
      notes = CASE WHEN ${set(f.notes)} THEN ${f.notes ?? null} ELSE notes END,
      "ownerId" = CASE WHEN ${set(f.ownerId)} THEN ${f.ownerId ?? null} ELSE "ownerId" END,
      tags = COALESCE(${f.tags ? JSON.stringify(f.tags) : null}::jsonb, tags),
      "priceListId" = CASE WHEN ${set(f.priceListId)}
        THEN (SELECT id FROM "priceLists" WHERE id = ${f.priceListId ?? null} AND "tenantId" = ${tenantId}) ELSE "priceListId" END,
      "updatedAt" = now()
    WHERE id = ${id} AND "tenantId" = ${tenantId}
    RETURNING id
  `);
  if (!rowsOf(result)[0]) return c.json({ error: 'Not found' }, 404);
  if (f.name) {
    // Keep the denormalised company name on linked contacts in step.
    await sharedDb.execute(sql`UPDATE "crmContacts" SET company = ${f.name} WHERE "tenantId" = ${tenantId} AND "companyId" = ${id}`);
  }
  const full = rowsOf(await sharedDb.execute(sql`${COMPANY_SELECT} WHERE co.id = ${id}`))[0]!;
  return c.json(companyRecord(full));
});
crmRouter.patch('/companies/:id', updateCompany);
crmRouter.put('/companies/:id', updateCompany);

crmRouter.delete('/companies/:id', wrap('DELETE /crm/companies/:id', async (c) => {
  const { tenantId } = c.get('tenantCtx');
  const r = await sharedDb.execute(sql`
    DELETE FROM "crmCompanies" WHERE id = ${c.req.param('id')!} AND "tenantId" = ${tenantId} RETURNING id
  `);
  if (!rowsOf(r)[0]) return c.json({ error: 'Not found' }, 404);
  return c.json({ ok: true });
}));

// ── Deals ─────────────────────────────────────────────────────

crmRouter.get('/deals', wrap('GET /crm/deals', async (c) => {
  const { tenantId } = c.get('tenantCtx');
  const { limit, offset, q } = paging(c);
  const like = q ? `%${q}%` : null;
  const stageQ = c.req.query('stage') ?? null;
  let status = c.req.query('status') ?? null;
  let stageId: string | null = null;
  if (stageQ === 'closed_won') status = 'won';
  else if (stageQ === 'closed_lost') status = 'lost';
  else if (stageQ) {
    const s = await resolveStage(tenantId, stageQ);
    if (!s?.id) return c.json([]);
    stageId = s.id;
  }
  const contactId = c.req.query('contactId') ?? c.req.query('contact_id') ?? null;
  const companyId = c.req.query('companyId') ?? c.req.query('company_id') ?? null;
  const owner = c.req.query('assigned_to') ?? c.req.query('ownerId') ?? null;
  const pipelineId = c.req.query('pipelineId') ?? null;
  const result = await sharedDb.execute(sql`${DEAL_SELECT}
    WHERE d."tenantId" = ${tenantId}
      AND (${status}::text IS NULL OR d.status = ${status})
      AND (${stageId}::text IS NULL OR (d."stageId" = ${stageId} AND d.status = 'open'))
      AND (${contactId}::text IS NULL OR d."contactId" = ${contactId})
      AND (${companyId}::text IS NULL OR d."companyId" = ${companyId})
      AND (${owner}::text IS NULL OR d."ownerId" = ${owner})
      AND (${pipelineId}::text IS NULL OR d."pipelineId" = ${pipelineId})
      AND (${like}::text IS NULL OR d.title ILIKE ${like} OR ct.name ILIKE ${like} OR co.name ILIKE ${like})
    ORDER BY d."createdAt" DESC
    LIMIT ${limit} OFFSET ${offset}
  `);
  return c.json(rowsOf(result).map(dealRecord));
}));

crmRouter.get('/deals/:id', wrap('GET /crm/deals/:id', async (c) => {
  const { tenantId } = c.get('tenantCtx');
  const row = await getDeal(tenantId, c.req.param('id')!);
  if (!row) return c.json({ error: 'Not found' }, 404);
  return c.json(dealRecord(row));
}));

function dealFields(b: Row) {
  return {
    title: str(pick(b, 'name', 'title')),
    value: numOrNull(pick(b, 'value', 'amount')),
    currency: str(pick(b, 'currency')),
    probability: numOrNull(pick(b, 'probability')),
    closeDate: str(pick(b, 'close_date', 'closeDate', 'expectedCloseDate', 'expected_close_date')),
    contactId: str(pick(b, 'contact_id', 'contactId')),
    companyId: str(pick(b, 'company_id', 'companyId')),
    ownerId: str(pick(b, 'assigned_to', 'assignedTo', 'ownerId')),
    notes: str(pick(b, 'notes')),
    status: str(pick(b, 'status')),
    lostReason: str(pick(b, 'lost_reason', 'lostReason')),
    forecastCategory: str(pick(b, 'forecast_category', 'forecastCategory')),
    stage: pick(b, 'stage_id', 'stageId', 'stage'),
  };
}

function validateDeal(f: ReturnType<typeof dealFields>): string | null {
  if (f.probability != null && (f.probability < 0 || f.probability > 100)) return 'probability must be 0 to 100';
  if (f.status && !['open', 'won', 'lost'].includes(f.status)) return 'status must be open, won or lost';
  if (f.forecastCategory && !(FORECAST_CATEGORIES as readonly string[]).includes(f.forecastCategory)) return `forecast_category must be one of ${FORECAST_CATEGORIES.join(', ')}`;
  if (f.closeDate && Number.isNaN(Date.parse(f.closeDate))) return 'close_date is invalid';
  return null;
}

crmRouter.post('/deals', wrap('POST /crm/deals', async (c) => {
  const { tenantId } = c.get('tenantCtx');
  const f = dealFields(await readBody(c));
  if (!f.title) return c.json({ error: 'name is required' }, 400);
  const err = validateDeal(f);
  if (err) return c.json({ error: err }, 400);
  const stage = (await resolveStage(tenantId, f.stage ?? null)) ?? (await resolveStage(tenantId, (await ensureStages(tenantId))[0]!['id']));
  if (stage === null) return c.json({ error: 'Unknown stage' }, 400);
  const status = stage?.slug === 'closed_won' ? 'won' : stage?.slug === 'closed_lost' ? 'lost' : (f.status ?? 'open');
  const row = rowsOf(await sharedDb.execute(sql`
    INSERT INTO "crmDeals" ("tenantId", title, value, currency, probability, "stageId", "pipelineId", "contactId", "companyId", "ownerId",
      "expectedCloseDate", status, notes, "lostReason", "closedAt", "forecastCategory")
    VALUES (${tenantId}, ${f.title}, ${f.value ?? 0}, ${f.currency ?? 'USD'}, ${f.probability ?? null},
      ${stage?.id ?? null}, ${stage?.pipelineId ?? null},
      (SELECT id FROM "crmContacts" WHERE id = ${f.contactId ?? null} AND "tenantId" = ${tenantId}),
      COALESCE((SELECT id FROM "crmCompanies" WHERE id = ${f.companyId ?? null} AND "tenantId" = ${tenantId}),
               (SELECT "companyId" FROM "crmContacts" WHERE id = ${f.contactId ?? null} AND "tenantId" = ${tenantId})),
      ${f.ownerId ?? null}, ${f.closeDate ?? null}::date, ${status}, ${f.notes ?? null},
      ${status === 'lost' ? (f.lostReason ?? null) : null}, ${status === 'open' ? null : new Date().toISOString()}::timestamptz, ${f.forecastCategory || null})
    RETURNING id
  `))[0]!;
  return c.json(dealRecord((await getDeal(tenantId, String(row['id'])))!), 201);
}));

async function createSalesOrderForWonDeal(c: C, deal: Row) {
  const { db, tenantId } = c.get('tenantCtx');
  if (!db) return;
  const dealId = String(deal['id']);
  const customerName = String(deal['companyName'] ?? deal['contactName'] ?? deal['title'] ?? 'Unknown');
  const existing = await db
    .select({ id: schema.entityRecords.id })
    .from(schema.entityRecords)
    .where(sql`${schema.entityRecords.tenantId} = ${tenantId} AND ${schema.entityRecords.entityType} = 'SalesOrder' AND ${schema.entityRecords.data}->>'deal_id' = ${dealId}`)
    .limit(1);
  if (existing.length) return;
  const soNumber = `SO-${Date.now()}`;
  await db.insert(schema.entityRecords).values({
    tenantId,
    entityType: 'SalesOrder',
    data: {
      number: soNumber,
      customer_name: customerName,
      deal_id: dealId,
      status: 'confirmed',
      total: Number(deal['value'] ?? 0),
      items: [],
      notes: `Auto-created from deal: ${String(deal['title'] ?? '')}`,
    },
  });
  await db.insert(schema.notifications).values({
    id: crypto.randomUUID(),
    tenantId,
    type: 'success',
    title: 'Deal won: sales order created',
    body: `${soNumber} created automatically for ${customerName}.`,
    read: false,
    link: '/dashboard/sales/orders',
    createdAt: new Date(),
  });
}

async function updateDeal(c: C, f: ReturnType<typeof dealFields>) {
  const { tenantId, identityId } = c.get('tenantCtx');
  const id = c.req.param('id')!;
  const err = validateDeal(f);
  if (err) return c.json({ error: err }, 400);
  if (f.title === null) return c.json({ error: 'name cannot be empty' }, 400);
  const before = await getDeal(tenantId, id);
  if (!before) return c.json({ error: 'Deal not found' }, 404);

  const stage = f.stage !== undefined ? await resolveStage(tenantId, f.stage) : undefined;
  if (stage === null) return c.json({ error: 'Unknown stage' }, 400);
  let status = (f.status ?? before['status']) as string;
  if (stage?.slug === 'closed_won') status = 'won';
  else if (stage?.slug === 'closed_lost') status = 'lost';
  else if (stage?.id && f.status === undefined) status = 'open';
  if (status === 'lost' && before['status'] !== 'lost' && !f.lostReason) {
    return c.json({ error: 'lost_reason is required when marking a deal lost' }, 400);
  }
  const newStageId = stage?.id ?? (before['stageId'] as string | null);
  const stageChanged = newStageId !== before['stageId'];
  const statusChanged = status !== before['status'];
  const set = <T>(v: T | undefined) => v !== undefined;

  await sharedDb.execute(sql`
    UPDATE "crmDeals" SET
      title = COALESCE(${f.title ?? null}, title),
      value = COALESCE(${f.value ?? null}::numeric, value),
      currency = COALESCE(${f.currency ?? null}, currency),
      probability = CASE WHEN ${set(f.probability)} THEN ${f.probability ?? null}::int ELSE probability END,
      "stageId" = ${newStageId},
      "pipelineId" = COALESCE(${stage?.pipelineId ?? null}, "pipelineId"),
      "contactId" = CASE WHEN ${set(f.contactId)}
        THEN (SELECT id FROM "crmContacts" WHERE id = ${f.contactId ?? null} AND "tenantId" = ${tenantId}) ELSE "contactId" END,
      "companyId" = CASE WHEN ${set(f.companyId)}
        THEN (SELECT id FROM "crmCompanies" WHERE id = ${f.companyId ?? null} AND "tenantId" = ${tenantId}) ELSE "companyId" END,
      "ownerId" = CASE WHEN ${set(f.ownerId)} THEN ${f.ownerId ?? null} ELSE "ownerId" END,
      "expectedCloseDate" = CASE WHEN ${set(f.closeDate)} THEN ${f.closeDate ?? null}::date ELSE "expectedCloseDate" END,
      notes = CASE WHEN ${set(f.notes)} THEN ${f.notes ?? null} ELSE notes END,
      "forecastCategory" = CASE WHEN ${set(f.forecastCategory)} THEN ${f.forecastCategory || null} ELSE "forecastCategory" END,
      status = ${status},
      "lostReason" = CASE WHEN ${status}::text = 'lost' THEN COALESCE(${f.lostReason ?? null}, "lostReason") ELSE NULL END,
      "stageChangedAt" = CASE WHEN ${stageChanged}::boolean THEN now() ELSE "stageChangedAt" END,
      "closedAt" = CASE WHEN ${status}::text = 'open' THEN NULL WHEN ${statusChanged}::boolean THEN now() ELSE "closedAt" END,
      "updatedAt" = now()
    WHERE id = ${id} AND "tenantId" = ${tenantId}
  `);
  const after = (await getDeal(tenantId, id))!;

  if (stageChanged || statusChanged) {
    const subject = status === 'open'
      ? `Moved to ${String(after['stageName'] ?? 'new stage')}`
      : `Marked ${status}${status === 'lost' && after['lostReason'] ? `: ${String(after['lostReason'])}` : ''}`;
    await sharedDb.execute(sql`
      INSERT INTO "crmActivities" ("tenantId", type, subject, "dealId", "contactId", "ownerId", "completedAt", metadata)
      VALUES (${tenantId}, 'stage_change', ${subject}, ${id}, ${(after['contactId'] as string) ?? null}, ${identityId}, now(),
        ${JSON.stringify({ from: before['stageName'], to: after['stageName'], status })}::jsonb)
    `);
  }
  if (statusChanged && status === 'won') {
    await createSalesOrderForWonDeal(c, after);
    await triggerWorkflow(tenantId, 'deal_won', { dealId: id });
  } else if (statusChanged && status === 'lost') {
    await triggerWorkflow(tenantId, 'deal_lost', { dealId: id });
  }
  return c.json(dealRecord(after));
}

crmRouter.patch('/deals/:id/stage', wrap('PATCH /crm/deals/:id/stage', async (c) => {
  const b = await readBody(c);
  const f = dealFields({ stage: pick(b, 'stage', 'stageId', 'stage_id'), lost_reason: pick(b, 'lost_reason', 'lostReason') });
  if (f.stage === undefined || f.stage === null || f.stage === '') return c.json({ error: 'stage is required' }, 400);
  return updateDeal(c, f);
}));

crmRouter.patch('/deals/:id', wrap('PATCH /crm/deals/:id', async (c) => updateDeal(c, dealFields(await readBody(c)))));
crmRouter.put('/deals/:id', wrap('PUT /crm/deals/:id', async (c) => updateDeal(c, dealFields(await readBody(c)))));

crmRouter.delete('/deals/:id', wrap('DELETE /crm/deals/:id', async (c) => {
  const { tenantId } = c.get('tenantCtx');
  const r = await sharedDb.execute(sql`
    DELETE FROM "crmDeals" WHERE id = ${c.req.param('id')!} AND "tenantId" = ${tenantId} RETURNING id
  `);
  if (!rowsOf(r)[0]) return c.json({ error: 'Not found' }, 404);
  return c.json({ ok: true });
}));

// ── Pipeline ──────────────────────────────────────────────────

crmRouter.get('/pipeline', wrap('GET /crm/pipeline', async (c) => {
  const { tenantId } = c.get('tenantCtx');
  const pipelineId = c.req.query('pipelineId') ?? null;
  const stages = (await ensureStages(tenantId)).filter((s) =>
    pipelineId ? s['pipelineId'] === pipelineId : true,
  );
  const deals = rowsOf(await sharedDb.execute(sql`${DEAL_SELECT}
    WHERE d."tenantId" = ${tenantId} AND (${pipelineId}::text IS NULL OR d."pipelineId" = ${pipelineId})
    ORDER BY d."createdAt" DESC LIMIT 5000
  `)).map(dealRecord);

  type Bucket = { stage_id: string | null; name: string; probability: number; deals: ReturnType<typeof dealRecord>[]; total_value: number; count: number };
  const pipeline: Record<string, Bucket> = {};
  for (const s of stages) {
    const slug = slugify(s['name']);
    pipeline[slug] ??= { stage_id: String(s['id']), name: String(s['name']), probability: Number(s['probability'] ?? 0), deals: [], total_value: 0, count: 0 };
  }
  pipeline['closed_won'] ??= { stage_id: null, name: 'Closed won', probability: 100, deals: [], total_value: 0, count: 0 };
  pipeline['closed_lost'] ??= { stage_id: null, name: 'Closed lost', probability: 0, deals: [], total_value: 0, count: 0 };
  for (const d of deals) {
    const bucket = pipeline[d.data.stage] ?? pipeline[slugify(stages[0]?.['name'])];
    if (!bucket) continue;
    bucket.deals.push(d);
    bucket.total_value += d.data.value;
    bucket.count += 1;
  }
  return c.json(pipeline);
}));
