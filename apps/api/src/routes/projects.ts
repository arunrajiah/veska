import { Hono } from 'hono';
import { zValidator } from '@hono/zod-validator';
import { z } from 'zod';
import { eq, and, desc, isNull, sql } from 'drizzle-orm';
import { schema } from '@veska/core';
import type { TenantContext } from '../middleware/tenant-context.js';

export const projectsRouter = new Hono<{ Variables: TenantContext }>();

const PROJECT_STATUSES = ['planning', 'active', 'on_hold', 'completed', 'cancelled'] as const;
const TASK_STATUSES = ['todo', 'in_progress', 'review', 'done'] as const;
const TASK_PRIORITIES = ['low', 'medium', 'high', 'urgent'] as const;

/** Older and seeded records use camelCase keys. Every answer also carries the names this API accepts. */
const FIELD_ALIASES: Record<string, string> = {
  startDate: 'start_date',
  endDate: 'end_date',
  managerName: 'owner',
  projectId: 'project_id',
  assigneeName: 'assignee',
  dueDate: 'due_date',
  estimatedHours: 'estimated_hours',
};

function withFieldNames<T extends { data: unknown }>(record: T): T {
  const data = { ...(record.data as Record<string, unknown>) };
  for (const [old, name] of Object.entries(FIELD_ALIASES)) {
    if (data[name] === undefined && data[old] !== undefined) data[name] = data[old];
  }
  return { ...record, data };
}

// ── Tasks (registered before /:id to avoid route conflict) ────

const tasksQuerySchema = z.object({
  projectId: z.string().optional(),
  assigneeId: z.string().optional(),
  status: z.string().optional(),
  limit: z.coerce.number().min(1).max(100).default(50),
  offset: z.coerce.number().min(0).default(0),
});

projectsRouter.get('/tasks', zValidator('query', tasksQuerySchema), async (c) => {
  const { db, tenantId } = c.get('tenantCtx');
  const { projectId, assigneeId, status } = c.req.valid('query');

  const conditions = [
    eq(schema.entityRecords.tenantId, tenantId),
    eq(schema.entityRecords.entityType, 'Task'),
    isNull(schema.entityRecords.deletedAt),
  ];

  if (projectId) {
    conditions.push(sql`COALESCE(${schema.entityRecords.data}->>'project_id', ${schema.entityRecords.data}->>'projectId') = ${projectId}`);
  }
  if (assigneeId) {
    conditions.push(sql`${schema.entityRecords.data}->>'assignee_id' = ${assigneeId}`);
  }
  if (status) {
    conditions.push(sql`${schema.entityRecords.data}->>'status' = ${status}`);
  }

  const records = await db.query.entityRecords.findMany({
    where: and(...conditions),
    orderBy: desc(schema.entityRecords.createdAt),
  });

  return c.json(records.map(withFieldNames));
});

projectsRouter.get('/tasks/:id{[0-9a-fA-F-]{36}}', async (c) => {
  const id = c.req.param('id');
  const { db, tenantId } = c.get('tenantCtx');

  const record = await db.query.entityRecords.findFirst({
    where: and(
      eq(schema.entityRecords.tenantId, tenantId),
      eq(schema.entityRecords.entityType, 'Task'),
      eq(schema.entityRecords.id, id),
      isNull(schema.entityRecords.deletedAt),
    ),
  });

  if (!record) return c.json({ error: 'Task not found' }, 404);
  return c.json(withFieldNames(record));
});

projectsRouter.post(
  '/tasks',
  zValidator(
    'json',
    z.object({
      title: z.string().min(1),
      description: z.string().optional(),
      project_id: z.string().optional(),
      assignee: z.string().optional(),
      status: z.enum(TASK_STATUSES).optional().default('todo'),
      priority: z.enum(TASK_PRIORITIES).optional().default('medium'),
      due_date: z.string().optional(),
      estimated_hours: z.number().nonnegative().optional(),
      notes: z.string().optional(),
    }),
  ),
  async (c) => {
    const { db, tenantId, identityId } = c.get('tenantCtx');
    const body = c.req.valid('json');

    const [record] = await db
      .insert(schema.entityRecords)
      .values({ tenantId, entityType: 'Task', data: body, createdBy: identityId })
      .returning();

    if (!record) return c.json({ error: 'Failed to create task' }, 500);
    return c.json(record, 201);
  },
);

projectsRouter.patch(
  '/tasks/:id{[0-9a-fA-F-]{36}}',
  zValidator(
    'json',
    z.object({
      title: z.string().min(1).optional(),
      description: z.string().optional(),
      project_id: z.string().optional(),
      assignee: z.string().optional(),
      status: z.enum(TASK_STATUSES).optional(),
      priority: z.enum(TASK_PRIORITIES).optional(),
      due_date: z.string().optional(),
      estimated_hours: z.number().nonnegative().optional(),
      notes: z.string().optional(),
    }),
  ),
  async (c) => {
    const id = c.req.param('id');
    const { db, tenantId } = c.get('tenantCtx');
    const body = c.req.valid('json');

    const task = await db.query.entityRecords.findFirst({
      where: and(
        eq(schema.entityRecords.tenantId, tenantId),
        eq(schema.entityRecords.entityType, 'Task'),
        eq(schema.entityRecords.id, id),
        isNull(schema.entityRecords.deletedAt),
      ),
    });

    if (!task) return c.json({ error: 'Task not found' }, 404);

    const [updated] = await db
      .update(schema.entityRecords)
      .set({
        data: { ...(task.data as Record<string, unknown>), ...body },
        updatedAt: new Date(),
      })
      .where(eq(schema.entityRecords.id, id))
      .returning();

    return c.json(updated && withFieldNames(updated));
  },
);

// ── Milestones (registered before /:id to avoid route conflict) ──

const milestonesQuerySchema = z.object({
  projectId: z.string().optional(),
  limit: z.coerce.number().min(1).max(100).default(50),
  offset: z.coerce.number().min(0).default(0),
});

projectsRouter.get('/milestones', zValidator('query', milestonesQuerySchema), async (c) => {
  const { db, tenantId } = c.get('tenantCtx');
  const { projectId } = c.req.valid('query');

  const conditions = [
    eq(schema.entityRecords.tenantId, tenantId),
    eq(schema.entityRecords.entityType, 'Milestone'),
    isNull(schema.entityRecords.deletedAt),
  ];

  if (projectId) {
    conditions.push(sql`COALESCE(${schema.entityRecords.data}->>'project_id', ${schema.entityRecords.data}->>'projectId') = ${projectId}`);
  }

  const records = await db.query.entityRecords.findMany({
    where: and(...conditions),
    orderBy: desc(schema.entityRecords.createdAt),
  });

  return c.json(records.map(withFieldNames));
});

projectsRouter.post(
  '/milestones',
  zValidator(
    'json',
    z.object({
      title: z.string().min(1),
      project_id: z.string().min(1),
      due_date: z.string().optional(),
      description: z.string().optional(),
    }),
  ),
  async (c) => {
    const { db, tenantId, identityId } = c.get('tenantCtx');
    const body = c.req.valid('json');

    const data = { ...body, completed: false };

    const [record] = await db
      .insert(schema.entityRecords)
      .values({ tenantId, entityType: 'Milestone', data, createdBy: identityId })
      .returning();

    if (!record) return c.json({ error: 'Failed to create milestone' }, 500);
    return c.json(record, 201);
  },
);

projectsRouter.patch(
  '/milestones/:id{[0-9a-fA-F-]{36}}',
  zValidator(
    'json',
    z.object({
      completed: z.boolean(),
    }),
  ),
  async (c) => {
    const id = c.req.param('id');
    const { db, tenantId } = c.get('tenantCtx');
    const { completed } = c.req.valid('json');

    const milestone = await db.query.entityRecords.findFirst({
      where: and(
        eq(schema.entityRecords.tenantId, tenantId),
        eq(schema.entityRecords.entityType, 'Milestone'),
        eq(schema.entityRecords.id, id),
        isNull(schema.entityRecords.deletedAt),
      ),
    });

    if (!milestone) return c.json({ error: 'Milestone not found' }, 404);

    const [updated] = await db
      .update(schema.entityRecords)
      .set({
        data: { ...(milestone.data as Record<string, unknown>), completed },
        updatedAt: new Date(),
      })
      .where(eq(schema.entityRecords.id, id))
      .returning();

    return c.json(updated && withFieldNames(updated));
  },
);

// ── Projects (/:id must come after static sub-routes) ─────────

const projectsQuerySchema = z.object({
  status: z.string().optional(),
  limit: z.coerce.number().min(1).max(100).default(50),
  offset: z.coerce.number().min(0).default(0),
});

projectsRouter.get('/', zValidator('query', projectsQuerySchema), async (c) => {
  const { db, tenantId } = c.get('tenantCtx');
  const { status } = c.req.valid('query');

  const conditions = [
    eq(schema.entityRecords.tenantId, tenantId),
    eq(schema.entityRecords.entityType, 'Project'),
    isNull(schema.entityRecords.deletedAt),
  ];

  if (status) {
    conditions.push(sql`${schema.entityRecords.data}->>'status' = ${status}`);
  }

  const records = await db.query.entityRecords.findMany({
    where: and(...conditions),
    orderBy: desc(schema.entityRecords.createdAt),
  });

  return c.json(records.map(withFieldNames));
});

projectsRouter.post(
  '/',
  zValidator(
    'json',
    z.object({
      name: z.string().min(1),
      description: z.string().optional(),
      status: z.enum(PROJECT_STATUSES).optional().default('planning'),
      start_date: z.string().optional(),
      end_date: z.string().optional(),
      owner: z.string().optional(),
      budget: z.number().nonnegative().optional(),
      notes: z.string().optional(),
    }),
  ),
  async (c) => {
    const { db, tenantId, identityId } = c.get('tenantCtx');
    const body = c.req.valid('json');

    const [record] = await db
      .insert(schema.entityRecords)
      .values({ tenantId, entityType: 'Project', data: body, createdBy: identityId })
      .returning();

    if (!record) return c.json({ error: 'Failed to create project' }, 500);
    return c.json(record, 201);
  },
);

projectsRouter.get('/:id{[0-9a-fA-F-]{36}}', async (c) => {
  const id = c.req.param('id');
  const { db, tenantId } = c.get('tenantCtx');

  const record = await db.query.entityRecords.findFirst({
    where: and(
      eq(schema.entityRecords.tenantId, tenantId),
      eq(schema.entityRecords.entityType, 'Project'),
      eq(schema.entityRecords.id, id),
      isNull(schema.entityRecords.deletedAt),
    ),
  });

  if (!record) return c.json({ error: 'Project not found' }, 404);
  return c.json(withFieldNames(record));
});

projectsRouter.patch(
  '/:id{[0-9a-fA-F-]{36}}',
  zValidator(
    'json',
    z.object({
      name: z.string().min(1).optional(),
      description: z.string().optional(),
      status: z.enum(PROJECT_STATUSES).optional(),
      start_date: z.string().optional(),
      end_date: z.string().optional(),
      owner: z.string().optional(),
      budget: z.number().nonnegative().optional(),
      notes: z.string().optional(),
    }),
  ),
  async (c) => {
    const id = c.req.param('id');
    const { db, tenantId } = c.get('tenantCtx');
    const body = c.req.valid('json');

    const project = await db.query.entityRecords.findFirst({
      where: and(
        eq(schema.entityRecords.tenantId, tenantId),
        eq(schema.entityRecords.entityType, 'Project'),
        eq(schema.entityRecords.id, id),
        isNull(schema.entityRecords.deletedAt),
      ),
    });

    if (!project) return c.json({ error: 'Project not found' }, 404);

    const [updated] = await db
      .update(schema.entityRecords)
      .set({
        data: { ...(project.data as Record<string, unknown>), ...body },
        updatedAt: new Date(),
      })
      .where(eq(schema.entityRecords.id, id))
      .returning();

    return c.json(updated && withFieldNames(updated));
  },
);
