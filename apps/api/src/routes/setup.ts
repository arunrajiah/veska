import { Hono } from 'hono';
import { zValidator } from '@hono/zod-validator';
import { z } from 'zod';
import { schema } from '@veska/core';
import type { TenantContext } from '../middleware/tenant-context.js';
import { sql } from 'drizzle-orm';
import { sharedDb } from '../shared.js';
import { AccountError, inviteUser } from '../lib/accounts.js';
import { handleRouteError } from '../lib/api-error.js';
import { upsertSettings } from './tenant-settings.js';

type Row = Record<string, unknown>;
const rowsOf = (r: unknown): Row[] => (r as { rows?: Row[] }).rows ?? (r as Row[]) ?? [];

export const setupRouter = new Hono<{ Variables: TenantContext }>();

const OnboardingSchema = z.object({
  company: z
    .object({
      name: z.string().min(1).max(256),
      industry: z.string().min(1),
      country: z.string().min(1),
      currency: z.string().length(3),
      size: z.string().min(1),
    })
    .optional(),
  modules: z.array(z.string()).optional(),
  teamMembers: z
    .array(
      z.object({
        email: z.string().email(),
        role: z.string().min(1),
      }),
    )
    .max(5)
    .optional(),
  aiEnabled: z.boolean().optional(),
});

setupRouter.post(
  '/onboarding',
  zValidator('json', OnboardingSchema),
  async (c) => {
    try {
      const body = c.req.valid('json');
      const { db, tenantId, identityId } = c.get('tenantCtx');

      // Store the tenant config as an entity record
      await db
        .insert(schema.entityRecords)
        .values({
          tenantId,
          entityType: 'TenantConfig',
          data: {
            company: body.company ?? null,
            modules: body.modules ?? [],
            aiEnabled: body.aiEnabled ?? true,
            onboardingCompletedAt: new Date().toISOString(),
          },
          createdBy: identityId,
        });

      // Seed tenant settings from onboarding company profile so
      // /dashboard/settings/general is pre-populated after onboarding.
      if (body.company) {
        void upsertSettings(tenantId, {
          companyName: body.company.name,
          companyCountry: body.company.country,
          currency: body.company.currency,
          ...(body.modules ? { enabledModules: body.modules } : {}),
        }).catch((err) =>
          console.warn('[setup/onboarding] Failed to seed tenant settings:', err),
        );
      }

      // Invite the team. One bad address must not undo the rest of the setup.
      const invites: Array<{ email: string; inviteUrl?: string; emailed?: boolean; error?: string }> = [];
      for (const member of body.teamMembers ?? []) {
        try {
          const role = rowsOf(await sharedDb.execute(sql`
            SELECT id FROM "roles" WHERE "tenantId" = ${tenantId}::uuid AND lower(name) = lower(${member.role}) LIMIT 1
          `))[0];
          const invite = await inviteUser(tenantId, {
            email: member.email,
            name: member.email.split('@')[0]!,
            roleId: (role?.['id'] as string | undefined) ?? null,
            invitedBy: identityId,
          });
          invites.push({ email: invite.email, inviteUrl: invite.inviteUrl, emailed: invite.emailed });
        } catch (err) {
          invites.push({ email: member.email, error: err instanceof AccountError ? err.message : 'Could not send the invite' });
        }
      }

      return c.json({ success: true, invites });
    } catch (err) {
      return handleRouteError(c, err, 'POST /setup/onboarding');
    }
  },
);
