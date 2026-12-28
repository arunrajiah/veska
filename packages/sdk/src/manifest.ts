import { z } from 'zod';

export const PluginPricingSchema = z.object({
  model: z.enum(['free', 'one_time', 'subscription', 'usage']),
  tiers: z
    .array(
      z.object({
        name: z.string(),
        monthly: z.number().nonnegative(),
        limits: z.record(z.string(), z.union([z.number(), z.literal('unlimited')])),
      }),
    )
    .optional(),
});

/** One setting the person installing the plugin fills in. `secret` values are stored encrypted and never shown again. */
export const PluginConfigFieldSchema = z.object({
  key: z.string().regex(/^[a-zA-Z][a-zA-Z0-9]*$/),
  label: z.string().min(1),
  type: z.enum(['text', 'secret', 'select']).default('text'),
  required: z.boolean().default(false),
  help: z.string().optional(),
  default: z.string().optional(),
  options: z.array(z.object({ value: z.string(), label: z.string() })).optional(),
});

/** Sign-in with the other service. The person installing supplies clientId and clientSecret. */
export const PluginOAuthSchema = z.object({
  authorizeUrl: z.string().url(),
  tokenUrl: z.string().url(),
  scopes: z.array(z.string()),
  /** How the client id and secret are sent when asking for tokens. */
  clientAuth: z.enum(['basic', 'body']).default('body'),
  authorizeParams: z.record(z.string(), z.string()).default({}),
  /** Extra values the service adds to its redirect, kept as config. For example realmId. */
  callbackParams: z.array(z.string()).default([]),
});

/** Webhooks sent to the plugin's own address. */
export const PluginInboundSchema = z.object({
  signature: z.enum(['stripe', 'shopify']),
  /** The config key that holds the signing secret. */
  secretKey: z.string(),
  /** Event name in the other service to exported function. */
  events: z.record(z.string(), z.string()),
});

export const PluginManifestSchema = z.object({
  id: z
    .string()
    .regex(
      /^[a-z0-9-]+\.[a-z0-9-]+\.[a-z0-9-]+$/,
      'Plugin ID must be in reverse-domain format: com.company.plugin',
    ),
  name: z.string().min(1).max(64),
  version: z.string().regex(/^\d+\.\d+\.\d+$/, 'Version must be semver: X.Y.Z'),
  description: z.string().max(512),
  author: z.object({
    name: z.string(),
    developerId: z.string(),
    email: z.string().email().optional(),
  }),
  veskaMinVersion: z.string(),
  capabilitiesRequired: z.array(z.string()),
  capabilitiesProvided: z.array(z.string()),
  entities: z.array(z.string()).default([]),
  workflows: z.array(z.string()).default([]),
  agents: z.array(z.string()).default([]),
  channels: z.array(z.string()).default([]),
  ui: z.string().optional(),
  config: z.array(PluginConfigFieldSchema).default([]),
  oauth: PluginOAuthSchema.optional(),
  /**
   * Veska events to exported functions. "Invoice.created", "Invoice.updated", or the status a
   * record just took: "Invoice.paid", "Deal.won".
   */
  events: z.record(z.string(), z.string()).default({}),
  inbound: PluginInboundSchema.optional(),
  /** Exported function that runs once after sign-in. It may return settings to keep. */
  onConnect: z.string().optional(),
  // Whitelisted external domains for fetch() calls
  networkWhitelist: z.array(z.string()).default([]),
  pricing: PluginPricingSchema,
  license: z.enum(['Apache-2.0', 'MIT', 'GPL-3.0', 'Commercial', 'Other']),
  homepage: z.string().url().optional(),
  supportEmail: z.string().email().optional(),
});

export type PluginManifest = z.infer<typeof PluginManifestSchema>;
export type PluginPricing = z.infer<typeof PluginPricingSchema>;
export type PluginConfigField = z.infer<typeof PluginConfigFieldSchema>;
export type PluginOAuth = z.infer<typeof PluginOAuthSchema>;
