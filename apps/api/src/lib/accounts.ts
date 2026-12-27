import { createHash, randomBytes } from 'node:crypto';
import { sql } from 'drizzle-orm';
import bcrypt from 'bcrypt';
import { TenantService, type Database } from '@veska/core';
import { sharedDb } from '../shared.js';
import { esc } from './html.js';
import { sendSystemEmail } from './system-mail.js';

type Row = Record<string, unknown>;
const rowsOf = (r: unknown): Row[] => (r as { rows?: Row[] }).rows ?? (r as Row[]) ?? [];

const SESSION_MS = 24 * 60 * 60 * 1000;
const INVITE_MS = 7 * 24 * 60 * 60 * 1000;
const RESET_MS = 60 * 60 * 1000;

export const adminBaseUrl = () => (process.env['ADMIN_BASE_URL'] ?? 'http://localhost:3000').replace(/\/+$/, '');
export const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');
export const newToken = () => randomBytes(32).toString('hex');
export const normaliseEmail = (email: string) => email.trim().toLowerCase();
export const hashPassword = (password: string) => bcrypt.hash(password, 12);

export function passwordProblem(password: unknown): string | null {
  if (typeof password !== 'string' || password.length < 8) return 'Password must be at least 8 characters';
  // bcrypt silently ignores everything past 72 bytes.
  if (Buffer.byteLength(password) > 72) return 'Password must be at most 72 bytes';
  return null;
}

/** The identity a user acts as, linking or creating it the first time it is needed. */
export async function ensureUserIdentity(tenantId: string, userId: string): Promise<string> {
  const user = rowsOf(await sharedDb.execute(sql`
    SELECT id, email, "identityId" FROM "users" WHERE id = ${userId}::uuid AND "tenantId" = ${tenantId}
  `))[0];
  if (!user) throw new Error('User not found');
  if (user['identityId']) return String(user['identityId']);

  const email = normaliseEmail(String(user['email']));
  // Guest and contact identities come from inbound messages, so their address is unproven
  // and must never be adopted by a staff account.
  let identityId = rowsOf(await sharedDb.execute(sql`
    SELECT i.id FROM "identities" i
    WHERE i."tenantId" = ${tenantId}::uuid
      AND (i.id = ${userId}::uuid OR (lower(i."channelIds"->>'email') = ${email} AND i.type NOT IN ('guest', 'contact', 'customer', 'vendor')))
      AND NOT EXISTS (SELECT 1 FROM "users" o WHERE o."identityId" = i.id AND o.id <> ${userId}::uuid)
    ORDER BY (i.id = ${userId}::uuid) DESC, i."createdAt" LIMIT 1
  `))[0]?.['id'];
  if (!identityId) {
    identityId = rowsOf(await sharedDb.execute(sql`
      INSERT INTO "identities" ("tenantId", type, "channelIds")
      VALUES (${tenantId}::uuid, 'employee', ${JSON.stringify({ email })}::jsonb) RETURNING id
    `))[0]!['id'];
  }
  const linked = rowsOf(await sharedDb.execute(sql`
    UPDATE "users" SET "identityId" = COALESCE("identityId", ${String(identityId)}::uuid)
    WHERE id = ${userId}::uuid RETURNING "identityId"
  `))[0]!;
  return String(linked['identityId']);
}

export interface SessionPayload {
  token: string;
  expiresAt: string;
  identityId: string;
  onboardingComplete: boolean;
  user: { id: string; email: string; tenantId: string };
}

/** Open a full session and return everything the admin app needs after sign-in. */
export async function openSession(
  tenantId: string,
  userId: string,
  meta: { ip?: string | null; userAgent?: string | null } = {},
): Promise<SessionPayload> {
  const token = newToken();
  const expiresAt = new Date(Date.now() + SESSION_MS).toISOString();
  await sharedDb.execute(sql`
    INSERT INTO sessions ("tenantId", "userId", token, "expiresAt", "ipAddress", "userAgent")
    VALUES (${tenantId}, ${userId}, ${token}, ${expiresAt}, ${meta.ip ?? null}, ${meta.userAgent ?? null})
  `);
  const user = rowsOf(await sharedDb.execute(sql`
    UPDATE "users" SET "lastLoginAt" = now() WHERE id = ${userId}::uuid AND "tenantId" = ${tenantId} RETURNING email
  `))[0];
  const configured = rowsOf(await sharedDb.execute(sql`
    SELECT EXISTS (SELECT 1 FROM "entityRecords" WHERE "tenantId" = ${tenantId}::uuid) AS ok
  `))[0];
  return {
    token,
    expiresAt,
    identityId: await ensureUserIdentity(tenantId, userId),
    onboardingComplete: Boolean(configured?.['ok']),
    user: { id: userId, email: String(user?.['email'] ?? ''), tenantId },
  };
}

export async function closeUserSessions(tenantId: string, userId: string): Promise<void> {
  await sharedDb.execute(sql`DELETE FROM sessions WHERE "tenantId" = ${tenantId} AND "userId" = ${userId}`);
}

// ── First run ─────────────────────────────────────────────────

export const signupAllowed = () => process.env['ALLOW_SIGNUP'] === 'true';

/** True while nobody can sign in yet, which is when the first admin may be created. */
export async function needsFirstAdmin(db: Pick<Database, 'execute'> = sharedDb): Promise<boolean> {
  const row = rowsOf(await db.execute(sql`SELECT EXISTS (SELECT 1 FROM "users" WHERE "passwordHash" IS NOT NULL) AS taken`))[0];
  return !row?.['taken'];
}

const slugify = (name: string) =>
  name.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48) || 'company';

/** Create a company with its first admin. Returns null when sign-up is closed. */
export async function createCompany(input: { companyName: string; name: string; email: string; password: string }) {
  const passwordHash = await hashPassword(input.password);
  const email = normaliseEmail(input.email);
  return sharedDb.transaction(async (tx) => {
    // Serialise so that two simultaneous first-run requests cannot both become admin.
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('veska.first_admin'))`);
    if (!signupAllowed() && !(await needsFirstAdmin(tx as unknown as Database))) return null;

    const base = slugify(input.companyName);
    const taken = rowsOf(await tx.execute(sql`SELECT 1 FROM "tenants" WHERE slug = ${base}`)).length > 0;
    const tenant = await new TenantService(tx as unknown as Database).createTenant({
      name: input.companyName.trim(),
      slug: taken ? `${base}-${randomBytes(3).toString('hex')}` : base,
      adminEmail: email,
    });
    const user = rowsOf(await tx.execute(sql`
      INSERT INTO "users" ("tenantId", email, name, status, "passwordHash", "isActive", "identityId")
      VALUES (${tenant.tenantId}, ${email}, ${input.name.trim()}, 'active', ${passwordHash}, true, ${tenant.adminIdentityId}::uuid)
      RETURNING id
    `))[0]!;
    await tx.execute(sql`
      INSERT INTO "userRoles" ("userId", "roleId") VALUES (${String(user['id'])}::uuid, ${tenant.defaultRoleIds['Admin']!}::uuid)
    `);
    return { tenantId: tenant.tenantId, userId: String(user['id']) };
  });
}

// ── Invites ───────────────────────────────────────────────────

export class AccountError extends Error {
  constructor(message: string, readonly status: 400 | 403 | 404 | 409) {
    super(message);
  }
}

export interface InviteResult {
  id: string;
  email: string;
  name: string;
  inviteUrl: string;
  /** Whether an email actually went out; when false the link must be shared by hand. */
  emailed: boolean;
}

/** Invite someone, or re-send the invite of someone who has not accepted yet. */
export async function inviteUser(
  tenantId: string,
  input: { email: string; name: string; roleId?: string | null; invitedBy?: string | null },
): Promise<InviteResult> {
  const email = normaliseEmail(input.email);
  const existing = rowsOf(await sharedDb.execute(sql`
    SELECT id, status FROM "users" WHERE "tenantId" = ${tenantId} AND lower(email) = ${email}
  `))[0];
  if (existing && existing['status'] !== 'invited') {
    throw new AccountError('A user with this email already exists', 409);
  }

  const user = rowsOf(await sharedDb.execute(sql`
    INSERT INTO "users" ("tenantId", email, name, status, "isActive")
    VALUES (${tenantId}, ${email}, ${input.name.trim()}, 'invited', false)
    ON CONFLICT ("tenantId", email) DO UPDATE SET name = EXCLUDED.name, "updatedAt" = now()
    RETURNING id
  `))[0]!;
  const id = String(user['id']);
  if (input.roleId) {
    await sharedDb.execute(sql`
      INSERT INTO "userRoles" ("userId", "roleId")
      SELECT ${id}::uuid, r.id FROM "roles" r WHERE r.id = ${input.roleId}::uuid AND r."tenantId"::text = ${tenantId}
      ON CONFLICT ("userId", "roleId") DO NOTHING
    `);
  }

  const token = newToken();
  // Only the newest link works.
  await sharedDb.execute(sql`UPDATE "inviteTokens" SET used = true WHERE "tenantId" = ${tenantId}::uuid AND email = ${email}`);
  await sharedDb.execute(sql`
    INSERT INTO "inviteTokens" ("tenantId", email, token, "expiresAt", "invitedBy")
    VALUES (${tenantId}::uuid, ${email}, ${hashToken(token)}, ${new Date(Date.now() + INVITE_MS).toISOString()}, ${input.invitedBy ?? null})
  `);

  const tenant = rowsOf(await sharedDb.execute(sql`SELECT name FROM "tenants" WHERE id = ${tenantId}::uuid`))[0];
  const company = String(tenant?.['name'] ?? 'Veska');
  const inviteUrl = `${adminBaseUrl()}/register?token=${token}`;
  const emailed = await sendSystemEmail(
    tenantId,
    email,
    `You are invited to ${company} on Veska`,
    `<p>Hi ${esc(input.name)},</p><p>You have been invited to join <strong>${esc(company)}</strong> on Veska.</p><p><a href="${esc(inviteUrl)}">Accept the invite and choose a password</a></p><p>The link works for 7 days.</p>`,
    'account.invite',
  );
  return { id, email, name: input.name.trim(), inviteUrl, emailed };
}

type TokenRow = { id: string; tenantId: string; email: string };

/** Atomically spend a one-time token, so that a link cannot be used twice. */
async function spendToken(table: 'inviteTokens' | 'passwordResetTokens', token: string): Promise<TokenRow | null> {
  const row = rowsOf(await sharedDb.execute(sql`
    UPDATE ${sql.identifier(table)} SET used = true
    WHERE token = ${hashToken(token)} AND used = false AND "expiresAt" > now()
    RETURNING id, "tenantId", email
  `))[0];
  return (row as TokenRow | undefined) ?? null;
}

export async function peekInvite(token: string): Promise<{ email: string; tenantName: string } | null> {
  const row = rowsOf(await sharedDb.execute(sql`
    SELECT it.email, t.name AS "tenantName" FROM "inviteTokens" it JOIN "tenants" t ON t.id = it."tenantId"
    WHERE it.token = ${hashToken(token)} AND it.used = false AND it."expiresAt" > now()
  `))[0];
  return row ? { email: String(row['email']), tenantName: String(row['tenantName'] ?? '') } : null;
}

export async function acceptInvite(token: string, name: string, password: string): Promise<boolean> {
  const passwordHash = await hashPassword(password);
  const invite = await spendToken('inviteTokens', token);
  if (!invite) return false;
  // Only an invited row can be activated: an admin may have removed the person meanwhile.
  const user = rowsOf(await sharedDb.execute(sql`
    UPDATE "users" SET name = ${name.trim()}, "passwordHash" = ${passwordHash}, "isActive" = true, status = 'active', "updatedAt" = now()
    WHERE "tenantId" = ${invite.tenantId} AND lower(email) = ${invite.email} AND status = 'invited'
    RETURNING id
  `))[0];
  if (!user) return false;
  await ensureUserIdentity(invite.tenantId, String(user['id']));
  return true;
}

// ── Password reset ────────────────────────────────────────────

/** Email a reset link for every account with this address. Silent when there is none. */
export async function requestPasswordReset(rawEmail: string): Promise<void> {
  const email = normaliseEmail(rawEmail);
  const users = rowsOf(await sharedDb.execute(sql`
    SELECT u.name, u."tenantId", t.name AS company FROM "users" u JOIN "tenants" t ON t.id::text = u."tenantId"
    WHERE lower(u.email) = ${email} AND u."isActive" AND u.status = 'active'
  `));
  for (const user of users) {
    const tenantId = String(user['tenantId']);
    const token = newToken();
    await sharedDb.execute(sql`UPDATE "passwordResetTokens" SET used = true WHERE "tenantId" = ${tenantId}::uuid AND email = ${email}`);
    await sharedDb.execute(sql`
      INSERT INTO "passwordResetTokens" ("tenantId", email, token, "expiresAt")
      VALUES (${tenantId}::uuid, ${email}, ${hashToken(token)}, ${new Date(Date.now() + RESET_MS).toISOString()})
    `);
    const url = `${adminBaseUrl()}/reset-password?token=${token}`;
    await sendSystemEmail(
      tenantId,
      email,
      'Reset your Veska password',
      `<p>Hi ${esc(user['name'])},</p><p>Someone asked to reset the password for your ${esc(user['company'])} account.</p><p><a href="${esc(url)}">Choose a new password</a></p><p>The link works for 1 hour. If this was not you, ignore this email.</p>`,
      'account.password_reset',
    );
  }
}

export async function resetPassword(token: string, password: string): Promise<boolean> {
  const passwordHash = await hashPassword(password);
  const reset = await spendToken('passwordResetTokens', token);
  if (!reset) return false;
  const user = rowsOf(await sharedDb.execute(sql`
    UPDATE "users" SET "passwordHash" = ${passwordHash}, "updatedAt" = now()
    WHERE "tenantId" = ${reset.tenantId} AND lower(email) = ${reset.email} AND "isActive" AND status = 'active'
    RETURNING id
  `))[0];
  if (!user) return false;
  // Whoever knew the old password is signed out.
  await closeUserSessions(reset.tenantId, String(user['id']));
  return true;
}
