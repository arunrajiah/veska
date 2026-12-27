import { Hono } from 'hono';
import { sql } from 'drizzle-orm';
import { DEFAULT_ROLES } from '@veska/core';
import { sharedDb } from '../shared.js';
import type { TenantContext } from '../middleware/tenant-context.js';
import type { SessionContext } from '../middleware/session.js';
import { exceedsOwnAccess } from '../lib/access-grants.js';

export const rolesRouter = new Hono<{ Variables: TenantContext & SessionContext }>();

// GET / — list all roles for a tenant with member count
rolesRouter.get('/', async (c) => {
  const { tenantId } = c.get('tenantCtx');

  const result = await sharedDb.execute(sql`
    SELECT
      r."id",
      r."tenantId",
      r."name",
      r."description",
      r."isSystem",
      r."capabilities" AS "permissions",
      r."createdAt",
      COUNT(ur."id")::int AS "memberCount"
    FROM "roles" r
    LEFT JOIN "userRoles" ur ON ur."roleId" = r."id"
    WHERE r."tenantId" = ${tenantId}
    GROUP BY r."id"
    ORDER BY r."isSystem" DESC, r."name" ASC
  `);

  return c.json({ roles: result.rows });
});

// POST /seed — seed system roles for a tenantId if they don't exist yet
rolesRouter.post('/seed', async (c) => {
  const { tenantId } = c.get('tenantCtx');

  const seeded: string[] = [];
  const skipped: string[] = [];

  for (const role of DEFAULT_ROLES) {
    const permissionsArray = JSON.stringify(role.capabilities);

    const result = await sharedDb.execute(sql`
      INSERT INTO "roles" ("tenantId", "name", "description", "isSystem", "capabilities")
      VALUES (
        ${tenantId},
        ${role.name},
        ${role.description},
        true,
        ${permissionsArray}::jsonb
      )
      ON CONFLICT ("tenantId", "name") DO NOTHING
      RETURNING "id", "name"
    `);

    if (result.rows.length) {
      seeded.push(role.name);
    } else {
      skipped.push(role.name);
    }
  }

  return c.json({ seeded, skipped });
});

// POST / — create a custom role
rolesRouter.post('/', async (c) => {
  const body = await c.req.json<{
    name: string;
    description?: string;
    permissions: string[];
  }>();

  const { tenantId } = c.get('tenantCtx');
  if (!body.name) return c.json({ error: 'name is required' }, 400);
  if (!Array.isArray(body.permissions)) {
    return c.json({ error: 'permissions must be an array' }, 400);
  }

  const blocked = await exceedsOwnAccess(c, body.permissions);
  if (blocked) return c.json({ error: blocked }, 403);
  const permissionsArray = JSON.stringify(body.permissions);

  try {
    const result = await sharedDb.execute(sql`
      INSERT INTO "roles" ("tenantId", "name", "description", "isSystem", "capabilities")
      VALUES (
        ${tenantId},
        ${body.name},
        ${body.description ?? null},
        false,
        ${permissionsArray}::jsonb
      )
      RETURNING "id", "tenantId", "name", "description", "isSystem", "capabilities" AS "permissions", "createdAt"
    `);
    return c.json(result.rows[0], 201);
  } catch (err: any) {
    if (err?.code === '23505') {
      return c.json({ error: 'A role with this name already exists in this tenant' }, 409);
    }
    throw err;
  }
});

// GET /:id — single role with its members
rolesRouter.get('/:id', async (c) => {
  const id = c.req.param('id');
  const { tenantId } = c.get('tenantCtx');

  const roleResult = await sharedDb.execute(sql`
    SELECT "id", "tenantId", "name", "description", "isSystem", "capabilities" AS "permissions", "createdAt"
    FROM "roles"
    WHERE "id" = ${id}::uuid AND "tenantId" = ${tenantId}
  `);
  if (!roleResult.rows.length) return c.json({ error: 'Role not found' }, 404);

  const membersResult = await sharedDb.execute(sql`
    SELECT u."id", u."email", u."name", u."avatarUrl", u."status"
    FROM "userRoles" ur
    JOIN "users" u ON u."id" = ur."userId"
    WHERE ur."roleId" = ${id}::uuid
    ORDER BY u."name" ASC
  `);

  return c.json({
    ...roleResult.rows[0],
    members: membersResult.rows,
  });
});

// PATCH /:id — update name, description, permissions (cannot modify system roles)
rolesRouter.patch('/:id', async (c) => {
  const id = c.req.param('id');
  const { tenantId } = c.get('tenantCtx');
  const body = await c.req.json<{
    name?: string;
    description?: string;
    permissions?: string[];
  }>();

  const existing = await sharedDb.execute(sql`
    SELECT "id", "isSystem" FROM "roles"
    WHERE "id" = ${id}::uuid AND "tenantId" = ${tenantId}
  `);
  if (!existing.rows.length) return c.json({ error: 'Role not found' }, 404);

  const role = existing.rows[0] as { id: string; isSystem: boolean };
  if (role.isSystem) {
    return c.json({ error: 'System roles cannot be modified' }, 403);
  }

  if (body.permissions !== undefined) {
    if (!Array.isArray(body.permissions)) return c.json({ error: 'permissions must be an array' }, 400);
    const blocked = await exceedsOwnAccess(c, body.permissions);
    if (blocked) return c.json({ error: blocked }, 403);
  }
  const permissionsArray =
    body.permissions !== undefined
      ? JSON.stringify(body.permissions)
      : null;

  const result = await sharedDb.execute(sql`
    UPDATE "roles"
    SET
      "name"        = COALESCE(${body.name ?? null}, "name"),
      "description" = COALESCE(${body.description ?? null}, "description"),
      "capabilities" = COALESCE(${permissionsArray}::jsonb, "capabilities"),
      "updatedAt"   = now()
    WHERE "id" = ${id}::uuid AND "tenantId" = ${tenantId}
    RETURNING "id", "tenantId", "name", "description", "isSystem", "capabilities" AS "permissions", "updatedAt"
  `);

  return c.json(result.rows[0]);
});

// DELETE /:id — hard delete (cannot delete system roles)
rolesRouter.delete('/:id', async (c) => {
  const id = c.req.param('id');
  const { tenantId } = c.get('tenantCtx');

  const existing = await sharedDb.execute(sql`
    SELECT "id", "isSystem" FROM "roles"
    WHERE "id" = ${id}::uuid AND "tenantId" = ${tenantId}
  `);
  if (!existing.rows.length) return c.json({ error: 'Role not found' }, 404);

  const role = existing.rows[0] as { id: string; isSystem: boolean };
  if (role.isSystem) {
    return c.json({ error: 'System roles cannot be deleted' }, 403);
  }

  await sharedDb.execute(sql`
    DELETE FROM "roles"
    WHERE "id" = ${id}::uuid AND "tenantId" = ${tenantId}
  `);

  return c.json({ success: true });
});
