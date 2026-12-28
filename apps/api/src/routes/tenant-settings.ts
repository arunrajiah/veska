import { Hono } from 'hono';
import { zValidator } from '@hono/zod-validator';
import { z } from 'zod';
import { sql } from 'drizzle-orm';
import * as net from 'node:net';
import { sharedDb } from '../shared.js';
import { encryptSecret } from '../lib/secrets.js';
import type { TenantContext } from '../middleware/tenant-context.js';

export const tenantSettingsRouter = new Hono<{ Variables: TenantContext }>();

// ── Helpers ───────────────────────────────────────────────────

const DEFAULT_SETTINGS = {
  tenantId: '',
  companyName: null,
  companyEmail: null,
  companyPhone: null,
  companyAddress: null,
  companyCity: null,
  companyCountry: null,
  companyPostcode: null,
  logoUrl: null,
  website: null,
  taxId: null,
  timezone: 'UTC',
  currency: 'USD',
  dateFormat: 'YYYY-MM-DD',
  primaryColor: '#6366f1',
  accentColor: '#8b5cf6',
  smtpHost: null,
  smtpPort: 587,
  smtpUser: null,
  smtpFromName: null,
  smtpFromEmail: null,
  enabledModules: ['crm', 'finance', 'hr', 'inventory', 'projects'],
  updatedAt: null,
};

function sanitizeRow(row: Record<string, unknown>) {
  const out = { ...row };
  if (out['smtpPassEncrypted']) {
    out['smtpPassEncrypted'] = '***';
  }
  return out;
}

// ── Schema ────────────────────────────────────────────────────

const UpdateSettingsSchema = z.object({
  companyName: z.string().optional().nullable(),
  companyEmail: z.string().email().optional().nullable(),
  companyPhone: z.string().optional().nullable(),
  companyAddress: z.string().optional().nullable(),
  companyCity: z.string().optional().nullable(),
  companyCountry: z.string().optional().nullable(),
  companyPostcode: z.string().optional().nullable(),
  logoUrl: z.string().url().optional().nullable(),
  website: z.string().optional().nullable(),
  taxId: z.string().optional().nullable(),
  timezone: z.string().optional(),
  currency: z.string().length(3).optional(),
  dateFormat: z.string().optional(),
  primaryColor: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
  accentColor: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
  smtpHost: z.string().optional().nullable(),
  smtpPort: z.number().int().optional(),
  smtpUser: z.string().optional().nullable(),
  smtpPass: z.string().optional().nullable(),
  smtpFromName: z.string().optional().nullable(),
  smtpFromEmail: z.string().email().optional().nullable(),
  enabledModules: z.array(z.string()).optional(),
});

// ── Routes ────────────────────────────────────────────────────

// GET /tenant-settings
tenantSettingsRouter.get('/', async (c) => {
  const { tenantId } = c.get('tenantCtx');
  try {
    const rows = await sharedDb.execute(
      sql`SELECT * FROM "tenantSettings" WHERE "tenantId" = ${tenantId}`,
    );
    const row = (rows as unknown as unknown[])[0] as Record<string, unknown> | undefined;
    if (!row) {
      return c.json({ ...DEFAULT_SETTINGS, tenantId });
    }
    return c.json(sanitizeRow(row));
  } catch (error) {
    return c.json({ error }, 500);
  }
});

// Shared upsert handler used by both PUT, PATCH, and the onboarding flow
export async function upsertSettings(
  tenantId: string,
  body: z.infer<typeof UpdateSettingsSchema>,
): Promise<Record<string, unknown>> {
  // Compute encrypted password if provided
  let smtpPassEncrypted: string | null | undefined = undefined;
  if ('smtpPass' in body) {
    smtpPassEncrypted = body.smtpPass ? encryptSecret(body.smtpPass) : null;
  }

  const enabledModulesJson =
    body.enabledModules !== undefined ? JSON.stringify(body.enabledModules) : undefined;

  await sharedDb.execute(sql`
    INSERT INTO "tenantSettings" (
      "tenantId",
      "companyName",
      "companyEmail",
      "companyPhone",
      "companyAddress",
      "companyCity",
      "companyCountry",
      "companyPostcode",
      "logoUrl",
      "website",
      "taxId",
      timezone,
      currency,
      "dateFormat",
      "primaryColor",
      "accentColor",
      "smtpHost",
      "smtpPort",
      "smtpUser",
      "smtpPassEncrypted",
      "smtpFromName",
      "smtpFromEmail",
      "enabledModules",
      "updatedAt"
    ) VALUES (
      ${tenantId},
      ${body.companyName ?? null},
      ${body.companyEmail ?? null},
      ${body.companyPhone ?? null},
      ${body.companyAddress ?? null},
      ${body.companyCity ?? null},
      ${body.companyCountry ?? null},
      ${body.companyPostcode ?? null},
      ${body.logoUrl ?? null},
      ${body.website ?? null},
      ${body.taxId ?? null},
      ${body.timezone ?? 'UTC'},
      ${body.currency ?? 'USD'},
      ${body.dateFormat ?? 'YYYY-MM-DD'},
      ${body.primaryColor ?? '#6366f1'},
      ${body.accentColor ?? '#8b5cf6'},
      ${body.smtpHost ?? null},
      ${body.smtpPort ?? 587},
      ${body.smtpUser ?? null},
      ${smtpPassEncrypted ?? null},
      ${body.smtpFromName ?? null},
      ${body.smtpFromEmail ?? null},
      ${enabledModulesJson ?? '["crm","finance","hr","inventory","projects"]'}::jsonb,
      now()
    )
    ON CONFLICT ("tenantId") DO UPDATE SET
      "companyName"       = CASE WHEN ${body.companyName !== undefined} THEN EXCLUDED."companyName" ELSE "tenantSettings"."companyName" END,
      "companyEmail"      = CASE WHEN ${body.companyEmail !== undefined} THEN EXCLUDED."companyEmail" ELSE "tenantSettings"."companyEmail" END,
      "companyPhone"      = CASE WHEN ${body.companyPhone !== undefined} THEN EXCLUDED."companyPhone" ELSE "tenantSettings"."companyPhone" END,
      "companyAddress"    = CASE WHEN ${body.companyAddress !== undefined} THEN EXCLUDED."companyAddress" ELSE "tenantSettings"."companyAddress" END,
      "companyCity"       = CASE WHEN ${body.companyCity !== undefined} THEN EXCLUDED."companyCity" ELSE "tenantSettings"."companyCity" END,
      "companyCountry"    = CASE WHEN ${body.companyCountry !== undefined} THEN EXCLUDED."companyCountry" ELSE "tenantSettings"."companyCountry" END,
      "companyPostcode"   = CASE WHEN ${body.companyPostcode !== undefined} THEN EXCLUDED."companyPostcode" ELSE "tenantSettings"."companyPostcode" END,
      "logoUrl"           = CASE WHEN ${body.logoUrl !== undefined} THEN EXCLUDED."logoUrl"       ELSE "tenantSettings"."logoUrl" END,
      "website"           = CASE WHEN ${body.website !== undefined} THEN EXCLUDED."website"       ELSE "tenantSettings"."website" END,
      "taxId"             = CASE WHEN ${body.taxId !== undefined} THEN EXCLUDED."taxId"           ELSE "tenantSettings"."taxId" END,
      timezone            = CASE WHEN ${body.timezone !== undefined} THEN EXCLUDED.timezone ELSE "tenantSettings".timezone END,
      currency            = CASE WHEN ${body.currency !== undefined} THEN EXCLUDED.currency ELSE "tenantSettings".currency END,
      "dateFormat"        = CASE WHEN ${body.dateFormat !== undefined} THEN EXCLUDED."dateFormat" ELSE "tenantSettings"."dateFormat" END,
      "primaryColor"      = CASE WHEN ${body.primaryColor !== undefined} THEN EXCLUDED."primaryColor" ELSE "tenantSettings"."primaryColor" END,
      "accentColor"       = CASE WHEN ${body.accentColor !== undefined} THEN EXCLUDED."accentColor" ELSE "tenantSettings"."accentColor" END,
      "smtpHost"          = CASE WHEN ${body.smtpHost !== undefined} THEN EXCLUDED."smtpHost"     ELSE "tenantSettings"."smtpHost" END,
      "smtpPort"          = CASE WHEN ${body.smtpPort !== undefined} THEN EXCLUDED."smtpPort" ELSE "tenantSettings"."smtpPort" END,
      "smtpUser"          = CASE WHEN ${body.smtpUser !== undefined} THEN EXCLUDED."smtpUser"     ELSE "tenantSettings"."smtpUser" END,
      "smtpPassEncrypted" = CASE WHEN ${smtpPassEncrypted !== undefined} THEN EXCLUDED."smtpPassEncrypted" ELSE "tenantSettings"."smtpPassEncrypted" END,
      "smtpFromName"      = CASE WHEN ${body.smtpFromName !== undefined} THEN EXCLUDED."smtpFromName" ELSE "tenantSettings"."smtpFromName" END,
      "smtpFromEmail"     = CASE WHEN ${body.smtpFromEmail !== undefined} THEN EXCLUDED."smtpFromEmail" ELSE "tenantSettings"."smtpFromEmail" END,
      "enabledModules"    = CASE WHEN ${enabledModulesJson !== undefined} THEN EXCLUDED."enabledModules" ELSE "tenantSettings"."enabledModules" END,
      "updatedAt"         = now()
  `);

  const updated = await sharedDb.execute(
    sql`SELECT * FROM "tenantSettings" WHERE "tenantId" = ${tenantId}`,
  );
  return (updated as unknown as unknown[])[0] as Record<string, unknown>;
}

// PATCH /tenant-settings — merge-update (partial)
tenantSettingsRouter.patch('/', zValidator('json', UpdateSettingsSchema), async (c) => {
  const { tenantId } = c.get('tenantCtx');
  const body = c.req.valid('json');
  try {
    const row = await upsertSettings(tenantId, body);
    return c.json(sanitizeRow(row));
  } catch (error) {
    return c.json({ error }, 500);
  }
});

// PUT /tenant-settings
tenantSettingsRouter.put('/', zValidator('json', UpdateSettingsSchema), async (c) => {
  const { tenantId } = c.get('tenantCtx');
  const body = c.req.valid('json');
  try {
    const row = await upsertSettings(tenantId, body);
    return c.json(sanitizeRow(row));
  } catch (error) {
    return c.json({ error }, 500);
  }
});

// POST /tenant-settings/test-smtp
tenantSettingsRouter.post('/test-smtp', async (c) => {
  const { tenantId } = c.get('tenantCtx');
  try {
    const rows = await sharedDb.execute(
      sql`SELECT "smtpHost", "smtpPort" FROM "tenantSettings" WHERE "tenantId" = ${tenantId}`,
    );
    const settings = (rows as unknown as unknown[])[0] as
      | { smtpHost: string | null; smtpPort: number | null }
      | undefined;

    if (!settings?.smtpHost) {
      return c.json({ success: false, error: 'SMTP not configured' });
    }

    const host = settings.smtpHost;
    const port = settings.smtpPort ?? 587;
    const start = Date.now();

    const result = await new Promise<{ success: boolean; latencyMs: number; error?: string }>(
      (resolve) => {
        const socket = net.createConnection({ host, port });
        const timer = setTimeout(() => {
          socket.destroy();
          resolve({ success: false, latencyMs: Date.now() - start, error: 'Connection timed out' });
        }, 5000);

        socket.on('connect', () => {
          clearTimeout(timer);
          socket.destroy();
          resolve({ success: true, latencyMs: Date.now() - start });
        });

        socket.on('error', (err) => {
          clearTimeout(timer);
          resolve({ success: false, latencyMs: Date.now() - start, error: err.message });
        });
      },
    );

    return c.json(result);
  } catch (error) {
    return c.json({ error }, 500);
  }
});

// POST /tenant-settings/seed-defaults
tenantSettingsRouter.post('/seed-defaults', async (c) => {
  const { tenantId } = c.get('tenantCtx');
  try {
    await sharedDb.execute(sql`
      INSERT INTO "tenantSettings" (
        "tenantId", "companyName", timezone, currency, "dateFormat",
        "primaryColor", "accentColor", "enabledModules", "updatedAt"
      ) VALUES (
        ${tenantId}, 'My Company', 'UTC', 'USD', 'YYYY-MM-DD',
        '#6366f1', '#8b5cf6', '["crm","finance","hr","inventory","projects"]'::jsonb, now()
      )
      ON CONFLICT ("tenantId") DO UPDATE SET
        "companyName"    = COALESCE("tenantSettings"."companyName", EXCLUDED."companyName"),
        timezone         = COALESCE("tenantSettings".timezone, EXCLUDED.timezone),
        currency         = COALESCE("tenantSettings".currency, EXCLUDED.currency),
        "dateFormat"     = COALESCE("tenantSettings"."dateFormat", EXCLUDED."dateFormat"),
        "primaryColor"   = COALESCE("tenantSettings"."primaryColor", EXCLUDED."primaryColor"),
        "accentColor"    = COALESCE("tenantSettings"."accentColor", EXCLUDED."accentColor"),
        "enabledModules" = COALESCE("tenantSettings"."enabledModules", EXCLUDED."enabledModules"),
        "updatedAt"      = now()
    `);

    const rows = await sharedDb.execute(
      sql`SELECT * FROM "tenantSettings" WHERE "tenantId" = ${tenantId}`,
    );
    const row = (rows as unknown as unknown[])[0] as Record<string, unknown>;
    return c.json(sanitizeRow(row));
  } catch (error) {
    return c.json({ error }, 500);
  }
});
