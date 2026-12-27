/** Setup by chat: turns a request into a proposal, and applies it once an admin agrees. */
import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { FieldDefinitionSchema, type LLMProvider } from '@veska/core';
import { sharedDb, sharedLlm } from '../shared.js';
import { ACTION_TYPES, CRM_EVENTS, ENTITY_TYPES, TRIGGER_TYPES, activationProblem, parseWorkflow } from './workflow-rules.js';

type Row = Record<string, unknown>;
type Db = Pick<typeof sharedDb, 'execute'>;
const rowsOf = (r: unknown): Row[] => (r as { rows?: Row[] }).rows ?? (r as Row[]) ?? [];
const json = (v: unknown) => JSON.stringify(v ?? null);

/** A problem the user can do something about. */
export class SetupError extends Error {}

const identifier = z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,63}$/);
const entitySchema = z.object({
  name: identifier,
  pluralName: identifier.optional(),
  label: z.string().min(1).max(100),
  pluralLabel: z.string().min(1).max(100).optional(),
  description: z.string().max(1000).nullish(),
  aiDescription: z.string().max(1000).nullish(),
  fields: z.array(FieldDefinitionSchema).max(100).default([]),
});
const roleSchema = z.object({
  name: z.string().trim().min(1).max(64),
  description: z.string().max(500).nullish(),
  capabilities: z.array(z.string().regex(/^(\*|[a-z_-]+:(read|write|\*))$/)).max(100),
});
const changeSchema = z.object({
  type: z.enum(['entity_definition', 'workflow_definition', 'role']),
  operation: z.enum(['create', 'update', 'delete']),
  resourceName: z.string().min(1).max(128),
  description: z.string().max(1000).default(''),
  after: z.unknown().optional(),
});

export interface ConfigChange extends z.infer<typeof changeSchema> {
  resourceId?: string;
  before?: unknown;
}
export interface ConfigDiff {
  id: string;
  tenantId: string;
  naturalLanguageRequest: string;
  summary: string;
  changes: ConfigChange[];
  createdAt: string;
  status: string;
}

const TABLE = { entity_definition: 'entityDefinitions', workflow_definition: 'workflowDefinitions', role: 'roles' } as const;

async function currentConfig(tenantId: string, db: Db = sharedDb) {
  // Named columns only: connections and their credentials never reach the model or the history.
  const [entities, workflows, roles] = await Promise.all([
    db.execute(sql`SELECT id, name, "pluralName", label, "pluralLabel", description, "aiDescription", fields, "isSystem" FROM "entityDefinitions" WHERE "tenantId"::text = ${tenantId}`),
    db.execute(sql`SELECT id, name, description, status, trigger, conditions, steps AS actions, false AS "isSystem" FROM "workflowDefinitions" WHERE "tenantId"::text = ${tenantId} AND status <> 'deleted'`),
    db.execute(sql`SELECT id, name, description, capabilities, "isSystem" FROM "roles" WHERE "tenantId"::text = ${tenantId}`),
  ]);
  return { entity_definition: rowsOf(entities), workflow_definition: rowsOf(workflows), role: rowsOf(roles) };
}

function validAfter(change: ConfigChange, before: Row | undefined): unknown {
  // Models often send only what changed.
  const merged = { ...before, ...(change.after as Row) };
  if (change.type === 'role') return roleSchema.parse({ ...merged, name: merged['name'] ?? change.resourceName });
  if (change.type === 'entity_definition') {
    const e = entitySchema.parse({ ...merged, name: merged['name'] ?? change.resourceName });
    return { ...e, pluralName: e.pluralName ?? `${e.name}s`, pluralLabel: e.pluralLabel ?? `${e.label}s` };
  }
  const wf = parseWorkflow({ status: 'active', ...merged, name: merged['name'] ?? change.resourceName });
  // Something incomplete is still useful as a draft that the user can finish.
  return activationProblem(wf) ? { ...wf, status: 'draft' } : wf;
}

const SYSTEM = `You configure Veska, a business platform with CRM, support and finance already built in. Turn the administrator's request into the smallest set of changes.
Return only JSON: {"summary": string, "changes": [{"type": "entity_definition"|"workflow_definition"|"role", "operation": "create"|"update"|"delete", "resourceName": string, "description": string, "after": object}]}
- entity_definition: a custom record type. after = {"name": "PascalCase", "label", "pluralLabel", "description", "fields": [{"name": "snake_case", "label", "type": "text"|"number"|"money"|"date"|"datetime"|"boolean"|"enum"|"email"|"phone"|"url", "required"?: boolean, "enumValues"?: string[] (for enum)}]}. Do not recreate these built-in types: ${ENTITY_TYPES.join(', ')}.
- workflow_definition: after = {"name", "description", "trigger": {"type": ${TRIGGER_TYPES.join('|')}, "entityType"?, "event"?, "fieldName"?, "newValue"?, "cron"? (UTC)}, "conditions": [{"field", "operator": "eq"|"ne"|"gt"|"gte"|"lt"|"lte"|"contains", "value"}], "actions": [{"type": ${ACTION_TYPES.join('|')}, "emailTemplate": "custom"?, "emailSubject"?, "emailBody"?, "message"?, "fieldName"?, "fieldValue"?, "recordEntityType"?, "recordData"?, "webhookUrl"?, "prompt"?, "waitMinutes"?}]}. Events: ${CRM_EVENTS.join(', ')}. Texts can use {{fieldName}}.
- role: after = {"name", "description", "capabilities": ["module:read" or "module:write"]}. Modules: crm, support, invoices, budgets, hr, payroll, inventory, orders, reports, workflows, settings.
Use the exact name of an existing item to update or delete it. Prefer adding over deleting. If the request needs no change, or is about something else, return an empty "changes" list and answer in "summary". Write the summary for a business owner, in plain words.`;

export async function proposeSetup(
  tenantId: string,
  request: string,
  history: Array<{ role: string; content: string }> = [],
  llm: LLMProvider = sharedLlm,
): Promise<ConfigDiff> {
  const config = await currentConfig(tenantId);
  const earlier = history.slice(-10).map((m) => `${m.role === 'user' ? 'Administrator' : 'You'}: ${String(m.content).slice(0, 2000)}`).join('\n');
  const { content } = await llm.complete({
    system: SYSTEM,
    messages: [{ role: 'user', content: `Current configuration:\n${JSON.stringify(config).slice(0, 60_000)}\n\n${earlier ? `Conversation so far:\n${earlier}\n\n` : ''}Request: ${request}` }],
    maxTokens: 6000,
  });
  let parsed: { summary: string; changes: ConfigChange[] };
  try {
    parsed = z.object({ summary: z.string(), changes: z.array(changeSchema).max(40).default([]) })
      .parse(JSON.parse(content.slice(content.indexOf('{'), content.lastIndexOf('}') + 1))) as typeof parsed;
  } catch {
    throw new SetupError('I could not turn that into a setup. Please describe it in a little more detail.');
  }
  const changes = parsed.changes.map((change): ConfigChange => {
    const existing = config[change.type].find((r) => String(r['name']).toLowerCase() === change.resourceName.toLowerCase());
    if (change.operation !== 'create' && !existing) throw new SetupError(`There is no "${change.resourceName}" to ${change.operation}.`);
    if (existing?.['isSystem']) throw new SetupError(`"${change.resourceName}" is built in and cannot be changed here.`);
    // Creating something that exists would fail on its unique name, so it becomes an update.
    const operation = change.operation === 'create' && existing ? 'update' : change.operation;
    try {
      return {
        ...change,
        operation,
        ...(existing ? { resourceId: String(existing['id']), before: existing } : {}),
        after: operation === 'delete' ? undefined : validAfter(change, existing),
      };
    } catch {
      throw new SetupError(`The proposal for "${change.resourceName}" was incomplete. Please try again with more detail.`);
    }
  });
  const diff: ConfigDiff = {
    id: randomUUID(), tenantId, naturalLanguageRequest: request, summary: parsed.summary, changes, createdAt: new Date().toISOString(), status: 'pending_approval',
  };
  if (changes.length) {
    await sharedDb.execute(sql`INSERT INTO "configProposals" (id, "tenantId", diff) VALUES (${diff.id}::uuid, ${tenantId}::uuid, ${json(diff)}::jsonb)`);
  }
  return diff;
}

export async function loadProposal(tenantId: string, id: string): Promise<ConfigDiff | null> {
  // "latest" is what a plain "yes" in the setup chat refers to.
  const row = rowsOf(await sharedDb.execute(sql`
    SELECT diff FROM "configProposals"
    WHERE "tenantId"::text = ${tenantId} AND status = 'pending_approval' AND "createdAt" > now() - interval '1 day'
      AND (${id} = 'latest' OR id::text = ${id})
    ORDER BY "createdAt" DESC LIMIT 1
  `))[0];
  return row ? (row['diff'] as ConfigDiff) : null;
}

/** Capabilities this proposal would hand out, and workflows it would switch on. */
export function whatItGrants(diff: ConfigDiff): { capabilities: string[]; workflows: unknown[] } {
  const live = diff.changes.filter((c) => c.operation !== 'delete');
  return {
    capabilities: live.filter((c) => c.type === 'role').flatMap((c) => (c.after as { capabilities: string[] }).capabilities),
    workflows: live.filter((c) => c.type === 'workflow_definition').map((c) => c.after),
  };
}

async function write(db: Db, tenantId: string, change: ConfigChange): Promise<string> {
  const a = change.after as Row;
  const id = change.resourceId ?? randomUUID();
  let result: unknown;
  if (change.operation === 'delete') {
    if (change.type === 'role') {
      const inUse = rowsOf(await db.execute(sql`SELECT 1 FROM "userRoles" WHERE "roleId"::text = ${id} LIMIT 1`)).length > 0;
      if (inUse) throw new SetupError(`The role "${change.resourceName}" is still given to people. Change their role first.`);
    }
    result = change.type === 'workflow_definition'
      ? await db.execute(sql`UPDATE "workflowDefinitions" SET status = 'deleted', enabled = false WHERE id::text = ${id} AND "tenantId"::text = ${tenantId} RETURNING id`)
      : await db.execute(sql`DELETE FROM ${sql.identifier(TABLE[change.type])} WHERE id::text = ${id} AND "tenantId"::text = ${tenantId} AND NOT "isSystem" RETURNING id`);
  } else if (change.type === 'entity_definition') {
    result = await db.execute(sql`
      INSERT INTO "entityDefinitions" (id, "tenantId", name, "pluralName", label, "pluralLabel", description, "aiDescription", fields)
      VALUES (${id}::uuid, ${tenantId}::uuid, ${a['name']}, ${a['pluralName']}, ${a['label']}, ${a['pluralLabel']}, ${a['description'] ?? null}, ${a['aiDescription'] ?? null}, ${json(a['fields'])}::jsonb)
      ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, "pluralName" = EXCLUDED."pluralName", label = EXCLUDED.label, "pluralLabel" = EXCLUDED."pluralLabel",
        description = EXCLUDED.description, "aiDescription" = EXCLUDED."aiDescription", fields = EXCLUDED.fields, "updatedAt" = now()
      WHERE "entityDefinitions"."tenantId" = EXCLUDED."tenantId" RETURNING id
    `);
  } else if (change.type === 'role') {
    result = await db.execute(sql`
      INSERT INTO "roles" (id, "tenantId", name, description, capabilities)
      VALUES (${id}::uuid, ${tenantId}::uuid, ${a['name']}, ${a['description'] ?? null}, ${json(a['capabilities'])}::jsonb)
      ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, description = EXCLUDED.description, capabilities = EXCLUDED.capabilities, "updatedAt" = now()
      WHERE "roles"."tenantId" = EXCLUDED."tenantId" AND NOT "roles"."isSystem" RETURNING id
    `);
  } else {
    result = await db.execute(sql`
      INSERT INTO "workflowDefinitions" (id, "tenantId", name, description, trigger, conditions, steps, "entryStep", status, enabled)
      VALUES (${id}::uuid, ${tenantId}::uuid, ${a['name']}, ${a['description'] ?? null}, ${json(a['trigger'])}::jsonb, ${json(a['conditions'])}::jsonb,
        ${json(a['actions'])}::jsonb, '0', ${a['status']}, ${a['status'] === 'active'})
      ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, description = EXCLUDED.description, trigger = EXCLUDED.trigger, conditions = EXCLUDED.conditions,
        steps = EXCLUDED.steps, status = EXCLUDED.status, enabled = EXCLUDED.enabled, "updatedAt" = now()
      WHERE "workflowDefinitions"."tenantId" = EXCLUDED."tenantId" RETURNING id
    `);
  }
  if (!rowsOf(result).length) throw new SetupError(`"${change.resourceName}" has changed since this was proposed. Please ask again.`);
  return id;
}

async function recordVersion(db: Db, tenantId: string, identityId: string | null, request: string, diff: unknown): Promise<string> {
  const config = await currentConfig(tenantId, db);
  const id = String(rowsOf(await db.execute(sql`
    INSERT INTO "configVersions" ("tenantId", version, config, "appliedBy", "naturalLanguageRequest", diff)
    VALUES (${tenantId}::uuid, ${new Date().toISOString()}, ${json(config)}::jsonb, ${identityId || null}::uuid, ${request}, ${json(diff)}::jsonb) RETURNING id
  `))[0]!['id']);
  await db.execute(sql`UPDATE "tenants" SET "currentConfigId" = ${id}::uuid, "updatedAt" = now() WHERE id::text = ${tenantId}`);
  return id;
}

export async function applySetup(tenantId: string, diff: ConfigDiff, identityId: string | null): Promise<{ success: true; configVersionId: string; appliedChanges: number }> {
  return sharedDb.transaction(async (raw) => {
    const tx = raw as unknown as Db;
    const claimed = rowsOf(await tx.execute(sql`
      UPDATE "configProposals" SET status = 'applied' WHERE id = ${diff.id}::uuid AND "tenantId"::text = ${tenantId} AND status = 'pending_approval' RETURNING id
    `));
    if (!claimed.length) throw new SetupError('This proposal has already been applied.');
    const changes: ConfigChange[] = [];
    for (const change of diff.changes) changes.push({ ...change, resourceId: await write(tx, tenantId, change) });
    const configVersionId = await recordVersion(tx, tenantId, identityId, diff.naturalLanguageRequest, { ...diff, changes, status: 'applied' });
    return { success: true as const, configVersionId, appliedChanges: changes.length };
  });
}

/** Go back to how things were right after the given version, by undoing everything newer. */
export async function rollbackSetup(tenantId: string, versionId: string, identityId: string | null): Promise<number> {
  return sharedDb.transaction(async (raw) => {
    const tx = raw as unknown as Db;
    const target = rowsOf(await tx.execute(sql`SELECT "createdAt" FROM "configVersions" WHERE id::text = ${versionId} AND "tenantId"::text = ${tenantId}`))[0];
    if (!target) throw new SetupError('That version does not exist.');
    const newer = rowsOf(await tx.execute(sql`
      SELECT diff FROM "configVersions" WHERE "tenantId"::text = ${tenantId}
        AND "createdAt" > (SELECT "createdAt" FROM "configVersions" WHERE id::text = ${versionId}) ORDER BY "createdAt" DESC
    `));
    const undone: ConfigChange[] = [];
    for (const v of newer) {
      for (const c of [...(((v['diff'] as Row | null)?.['changes'] ?? []) as ConfigChange[])].reverse()) {
        const inverse: ConfigChange = c.operation === 'create'
          ? { ...c, operation: 'delete', before: c.after, after: undefined }
          : { ...c, operation: c.operation === 'delete' ? 'create' : 'update', before: c.after, after: c.before };
        await write(tx, tenantId, inverse);
        undone.push(inverse);
      }
    }
    await recordVersion(tx, tenantId, identityId, `Rollback to version ${versionId}`, { rollbackTo: versionId, changes: undone });
    return undone.length;
  });
}
