import { Hono } from 'hono';
import { sql } from 'drizzle-orm';
import { sharedDb } from '../shared.js';
import type { TenantContext } from '../middleware/tenant-context.js';
import type { SessionContext } from '../middleware/session.js';
import { AccountError, closeUserSessions, inviteUser } from '../lib/accounts.js';
import { exceedsOwnAccess, isLastAdmin, tenantRole } from '../lib/access-grants.js';

export const usersRouter = new Hono<{ Variables: TenantContext & SessionContext }>();

// GET / — list all users for a tenant with their roles
usersRouter.get('/', async (c) => {
  const { tenantId } = c.get('tenantCtx');

  const result = await sharedDb.execute(sql`
    SELECT
      u."id",
      u."email",
      u."name",
      u."avatarUrl",
      u."status",
      u."identityId",
      u."lastLoginAt",
      u."createdAt",
      COALESCE(
        json_agg(
          json_build_object('id', r."id", 'name', r."name")
        ) FILTER (WHERE r."id" IS NOT NULL),
        '[]'
      ) AS "roles"
    FROM "users" u
    LEFT JOIN "userRoles" ur ON ur."userId" = u."id"
    LEFT JOIN "roles" r ON r."id" = ur."roleId"
    WHERE u."tenantId" = ${tenantId}
    GROUP BY u."id"
    ORDER BY u."createdAt" DESC
  `);

  return c.json({ users: result.rows });
});

// GET /me — the signed-in person's own profile
usersRouter.get('/me', async (c) => {
  const { tenantId } = c.get('tenantCtx');
  const result = await sharedDb.execute(sql`
    SELECT "id", "email", "name", "avatarUrl" FROM "users"
    WHERE "id" = ${c.get('userId')}::uuid AND "tenantId" = ${tenantId}
  `);
  if (!result.rows.length) return c.json({ error: 'User not found' }, 404);
  return c.json(result.rows[0]);
});

// GET /:id — single user with roles
usersRouter.get('/:id', async (c) => {
  const id = c.req.param('id');
  const { tenantId } = c.get('tenantCtx');

  const result = await sharedDb.execute(sql`
    SELECT
      u."id",
      u."email",
      u."name",
      u."avatarUrl",
      u."status",
      u."lastLoginAt",
      u."createdAt",
      COALESCE(
        json_agg(
          json_build_object('id', r."id", 'name', r."name")
        ) FILTER (WHERE r."id" IS NOT NULL),
        '[]'
      ) AS "roles"
    FROM "users" u
    LEFT JOIN "userRoles" ur ON ur."userId" = u."id"
    LEFT JOIN "roles" r ON r."id" = ur."roleId"
    WHERE u."id" = ${id}::uuid
      AND u."tenantId" = ${tenantId}
    GROUP BY u."id"
  `);

  if (!result.rows.length) return c.json({ error: 'User not found' }, 404);
  return c.json(result.rows[0]);
});

// POST / — invite a new user (or send a fresh link to someone who has not accepted yet)
usersRouter.post('/', async (c) => {
  const { tenantId } = c.get('tenantCtx');
  const body = await c.req.json<{ email?: string; name?: string; roleId?: string }>();
  const email = String(body.email ?? '').trim();
  const name = String(body.name ?? '').trim();
  if (!name || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return c.json({ error: 'A name and a valid email address are required' }, 400);
  }
  if (body.roleId) {
    const role = await tenantRole(tenantId, body.roleId);
    if (!role) return c.json({ error: 'Role not found' }, 404);
    const blocked = await exceedsOwnAccess(c, role.capabilities);
    if (blocked) return c.json({ error: blocked }, 403);
  }
  try {
    return c.json(await inviteUser(tenantId, { email, name, roleId: body.roleId, invitedBy: c.get('userId') }), 201);
  } catch (err) {
    if (err instanceof AccountError) return c.json({ error: err.message }, err.status);
    throw err;
  }
});

// PATCH /:id — update name, avatarUrl, status
usersRouter.patch('/:id', async (c) => {
  const id = c.req.param('id');
  const { tenantId } = c.get('tenantCtx');
  const body = await c.req.json<{ name?: string; avatarUrl?: string; status?: string }>();

  // Verify user exists
  const existing = await sharedDb.execute(sql`
    SELECT "id" FROM "users"
    WHERE "id" = ${id}::uuid AND "tenantId" = ${tenantId}
  `);
  if (!existing.rows.length) return c.json({ error: 'User not found' }, 404);

  if (body.status !== undefined && !['active', 'deactivated'].includes(body.status)) {
    return c.json({ error: 'status must be active or deactivated' }, 400);
  }
  if (body.status === 'deactivated' && (await isLastAdmin(tenantId, id))) {
    return c.json({ error: 'This is the only admin. Make someone else an admin first.' }, 409);
  }

  const result = await sharedDb.execute(sql`
    UPDATE "users"
    SET
      "name"      = COALESCE(${body.name ?? null}, "name"),
      "avatarUrl" = COALESCE(${body.avatarUrl ?? null}, "avatarUrl"),
      "status"    = CASE WHEN ${body.status ?? null}::text = 'active' AND "passwordHash" IS NULL THEN "status" ELSE COALESCE(${body.status ?? null}, "status") END,
      "isActive"  = CASE ${body.status ?? null}::text WHEN 'deactivated' THEN false WHEN 'active' THEN "passwordHash" IS NOT NULL ELSE "isActive" END,
      "updatedAt" = now()
    WHERE "id" = ${id}::uuid
      AND "tenantId" = ${tenantId}
    RETURNING "id", "email", "name", "avatarUrl", "status", "updatedAt"
  `);
  if (body.status === 'deactivated') await closeUserSessions(tenantId, id);

  return c.json(result.rows[0]);
});

// DELETE /:id — hard delete (cascades userRoles)
usersRouter.delete('/:id', async (c) => {
  const id = c.req.param('id');
  const { tenantId } = c.get('tenantCtx');

  const existing = await sharedDb.execute(sql`
    SELECT "id" FROM "users"
    WHERE "id" = ${id}::uuid AND "tenantId" = ${tenantId}
  `);
  if (!existing.rows.length) return c.json({ error: 'User not found' }, 404);

  if (await isLastAdmin(tenantId, id)) {
    return c.json({ error: 'This is the only admin. Make someone else an admin first.' }, 409);
  }

  await closeUserSessions(tenantId, id);
  await sharedDb.execute(sql`
    DELETE FROM "users"
    WHERE "id" = ${id}::uuid AND "tenantId" = ${tenantId}
  `);

  return c.json({ success: true });
});

// POST /:id/roles — assign a role to a user
usersRouter.post('/:id/roles', async (c) => {
  const userId = c.req.param('id');
  const { tenantId } = c.get('tenantCtx');
  const body = await c.req.json<{ roleId: string }>();

  if (!body.roleId) return c.json({ error: 'roleId is required' }, 400);

  // Verify user exists in tenant
  const userCheck = await sharedDb.execute(sql`
    SELECT "id" FROM "users"
    WHERE "id" = ${userId}::uuid AND "tenantId" = ${tenantId}
  `);
  if (!userCheck.rows.length) return c.json({ error: 'User not found' }, 404);

  const role = await tenantRole(tenantId, body.roleId);
  if (!role) return c.json({ error: 'Role not found' }, 404);
  const blocked = await exceedsOwnAccess(c, role.capabilities);
  if (blocked) return c.json({ error: blocked }, 403);

  await sharedDb.execute(sql`
    INSERT INTO "userRoles" ("userId", "roleId")
    VALUES (${userId}::uuid, ${body.roleId}::uuid)
    ON CONFLICT ("userId", "roleId") DO NOTHING
  `);

  return c.json({ success: true });
});

// DELETE /:id/roles/:roleId — remove a role from a user
usersRouter.delete('/:id/roles/:roleId', async (c) => {
  const userId = c.req.param('id');
  const roleId = c.req.param('roleId');
  const { tenantId } = c.get('tenantCtx');

  // Verify user exists in tenant
  const userCheck = await sharedDb.execute(sql`
    SELECT "id" FROM "users"
    WHERE "id" = ${userId}::uuid AND "tenantId" = ${tenantId}
  `);
  if (!userCheck.rows.length) return c.json({ error: 'User not found' }, 404);

  const role = await tenantRole(tenantId, roleId);
  if (role?.capabilities.includes('*') && (await isLastAdmin(tenantId, userId))) {
    return c.json({ error: 'This is the only admin. Make someone else an admin first.' }, 409);
  }

  await sharedDb.execute(sql`
    DELETE FROM "userRoles"
    WHERE "userId" = ${userId}::uuid
      AND "roleId" = ${roleId}::uuid
  `);

  return c.json({ success: true });
});
