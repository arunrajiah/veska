-- Platform core: account tokens, session identity, chat channel routing, agent state,
-- persisted configuration proposals and workflow step history.

-- ── Accounts ──────────────────────────────────────────────────
-- Tokens are stored as SHA-256 hashes; the raw value only ever exists in the link.
CREATE TABLE IF NOT EXISTS "inviteTokens" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "tenantId" uuid NOT NULL REFERENCES "tenants"("id") ON DELETE CASCADE,
  "email" text NOT NULL,
  "token" text NOT NULL UNIQUE,
  "expiresAt" timestamptz NOT NULL,
  "used" boolean NOT NULL DEFAULT false,
  "invitedBy" text,
  "createdAt" timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS "inviteTokensTenantEmailIdx" ON "inviteTokens"("tenantId", "email");

CREATE TABLE IF NOT EXISTS "passwordResetTokens" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "tenantId" uuid NOT NULL REFERENCES "tenants"("id") ON DELETE CASCADE,
  "email" text NOT NULL,
  "token" text NOT NULL UNIQUE,
  "expiresAt" timestamptz NOT NULL,
  "used" boolean NOT NULL DEFAULT false,
  "createdAt" timestamptz NOT NULL DEFAULT now()
);

-- The identity a user acts as. Resolved from the session, never from a request header.
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "identityId" uuid REFERENCES "identities"("id") ON DELETE SET NULL;
UPDATE "users" u SET "identityId" = i."id"
  FROM "identities" i
  WHERE u."identityId" IS NULL AND i."id" = u."id" AND i."tenantId"::text = u."tenantId";
UPDATE "users" u SET "identityId" = i."id"
  FROM (
    SELECT DISTINCT ON ("tenantId", lower("channelIds"->>'email')) "id", "tenantId", lower("channelIds"->>'email') AS email
    FROM "identities"
    WHERE "channelIds"->>'email' IS NOT NULL AND "type" NOT IN ('guest', 'contact', 'customer', 'vendor')
    ORDER BY "tenantId", lower("channelIds"->>'email'), "createdAt"
  ) i
  WHERE u."identityId" IS NULL AND i."tenantId"::text = u."tenantId" AND i.email = lower(u."email");

-- One permission vocabulary. Tenants created before this used '*.*' for admins, which the
-- API permission check never matched.
UPDATE "roles" SET "capabilities" = "capabilities" || '["*"]'::jsonb
  WHERE "capabilities" ? '*.*' AND NOT "capabilities" ? '*';
-- Writes to these modules are now permission checked, so built-in roles need them granted.
UPDATE "roles" SET "capabilities" = "capabilities" || '["crm:read","crm:write","support:read","support:write","inventory:read","inventory:write","workflows:write"]'::jsonb
  WHERE "isSystem" AND "name" = 'Manager' AND NOT "capabilities" ? 'crm:write';

-- ── Chat channels ─────────────────────────────────────────────
-- Each connection gets its own unguessable webhook address, which is what ties an inbound
-- message to a tenant.
ALTER TABLE "channelConfigs" ADD COLUMN IF NOT EXISTS "webhookKey" text;
CREATE UNIQUE INDEX IF NOT EXISTS "channelConfigsWebhookKeyIdx" ON "channelConfigs"("webhookKey");

-- One-time codes a signed-in user sends from Slack, WhatsApp or Telegram to prove the
-- chat account is theirs.
CREATE TABLE IF NOT EXISTS "channelLinkCodes" (
  "code" text PRIMARY KEY,
  "tenantId" uuid NOT NULL REFERENCES "tenants"("id") ON DELETE CASCADE,
  "userId" uuid NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "expiresAt" timestamptz NOT NULL,
  "createdAt" timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS "channelLinks" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "tenantId" uuid NOT NULL REFERENCES "tenants"("id") ON DELETE CASCADE,
  "userId" uuid NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "channelName" text NOT NULL,
  "senderId" text NOT NULL,
  "createdAt" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "channelLinksSenderKey" UNIQUE ("tenantId", "channelName", "senderId")
);
CREATE INDEX IF NOT EXISTS "channelLinksUserIdx" ON "channelLinks"("userId");

-- ── Agent ─────────────────────────────────────────────────────
ALTER TABLE "aiConversations" ADD COLUMN IF NOT EXISTS "userId" text;
ALTER TABLE "aiConversations" ADD COLUMN IF NOT EXISTS "channelKey" text;
CREATE UNIQUE INDEX IF NOT EXISTS "aiConversationsChannelKeyIdx" ON "aiConversations"("tenantId", "channelKey");

-- Actions the agent has proposed and is waiting for the user to confirm.
CREATE TABLE IF NOT EXISTS "agentPendingActions" (
  "conversationId" uuid PRIMARY KEY REFERENCES "aiConversations"("id") ON DELETE CASCADE,
  "tenantId" uuid NOT NULL REFERENCES "tenants"("id") ON DELETE CASCADE,
  "userId" uuid NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "actions" jsonb NOT NULL,
  "expiresAt" timestamptz NOT NULL
);

-- ── Setup by chat ─────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS "configProposals" (
  "id" uuid PRIMARY KEY,
  "tenantId" uuid NOT NULL REFERENCES "tenants"("id") ON DELETE CASCADE,
  "diff" jsonb NOT NULL,
  "status" text NOT NULL DEFAULT 'pending_approval',
  "createdAt" timestamptz NOT NULL DEFAULT now()
);

-- ── Workflows ─────────────────────────────────────────────────
ALTER TABLE "workflowDefinitions" ADD COLUMN IF NOT EXISTS "conditions" jsonb NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE "workflowDefinitions" ADD COLUMN IF NOT EXISTS "status" text NOT NULL DEFAULT 'active'; -- active | inactive | draft | deleted
ALTER TABLE "workflowDefinitions" ADD COLUMN IF NOT EXISTS "lastScheduledAt" timestamptz;
UPDATE "workflowDefinitions" SET "status" = 'inactive' WHERE NOT "enabled" AND "status" = 'active';
ALTER TABLE "workflowRuns" ADD COLUMN IF NOT EXISTS "resumeAt" timestamptz;
ALTER TABLE "workflowRuns" ADD COLUMN IF NOT EXISTS "updatedAt" timestamptz NOT NULL DEFAULT now();
CREATE INDEX IF NOT EXISTS "workflowRunsOpenIdx" ON "workflowRuns"("status") WHERE "status" IN ('pending', 'running', 'waiting');

-- Record changes that a workflow is listening for. Written in the same transaction as the
-- change itself, so nothing is missed whichever screen, form, import or agent made it.
CREATE TABLE IF NOT EXISTS "workflowEvents" (
  "id" bigserial PRIMARY KEY,
  "tenantId" text NOT NULL,
  "type" text NOT NULL,
  "entityType" text NOT NULL,
  "recordId" text NOT NULL,
  "record" jsonb NOT NULL,
  "changed" text[] NOT NULL DEFAULT '{}',
  "createdAt" timestamptz NOT NULL DEFAULT now()
);

-- Runs as its owner because the restricted runtime role writes the source tables.
CREATE OR REPLACE FUNCTION "veskaWorkflowEvent"() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  row_new jsonb := to_jsonb(NEW);
  row_old jsonb := CASE WHEN TG_OP = 'UPDATE' THEN to_jsonb(OLD) ELSE '{}'::jsonb END;
  kind text := TG_ARGV[0];
  evt text := CASE WHEN TG_OP = 'INSERT' THEN 'entity_created' ELSE 'entity_updated' END;
  keys text[];
BEGIN
  -- A workflow's own writes never start another workflow, so they cannot loop.
  IF current_setting('veska.workflow', true) = '1' THEN RETURN NULL; END IF;
  IF row_new->>'deletedAt' IS NOT NULL THEN RETURN NULL; END IF;
  IF kind IS NULL THEN
    kind := row_new->>'entityType';
    row_new := COALESCE(row_new->'data', '{}'::jsonb)
      || jsonb_build_object('id', NEW."id", 'createdAt', row_new->'createdAt', 'updatedAt', row_new->'updatedAt');
    row_old := COALESCE(row_old->'data', '{}'::jsonb);
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM "workflowDefinitions" d
    WHERE d."tenantId"::text = NEW."tenantId"::text AND d."enabled"
      AND d."trigger"->>'type' = evt AND lower(d."trigger"->>'entityType') = lower(kind)
  ) THEN RETURN NULL; END IF;
  SELECT COALESCE(array_agg(n.key), '{}') INTO keys FROM jsonb_each(row_new) n
    WHERE n.key NOT IN ('id', 'createdAt', 'updatedAt') AND n.value IS DISTINCT FROM row_old->n.key;
  IF TG_OP = 'UPDATE' AND cardinality(keys) = 0 THEN RETURN NULL; END IF;
  INSERT INTO "workflowEvents" ("tenantId", "type", "entityType", "recordId", "record", "changed")
    VALUES (NEW."tenantId"::text, evt, kind, NEW."id"::text, row_new, keys);
  RETURN NULL;
END $$;

DROP TRIGGER IF EXISTS "workflowEvent" ON "entityRecords";
CREATE TRIGGER "workflowEvent" AFTER INSERT OR UPDATE ON "entityRecords" FOR EACH ROW EXECUTE FUNCTION "veskaWorkflowEvent"();
DROP TRIGGER IF EXISTS "workflowEvent" ON "crmContacts";
CREATE TRIGGER "workflowEvent" AFTER INSERT OR UPDATE ON "crmContacts" FOR EACH ROW EXECUTE FUNCTION "veskaWorkflowEvent"('CRMContact');
DROP TRIGGER IF EXISTS "workflowEvent" ON "crmDeals";
CREATE TRIGGER "workflowEvent" AFTER INSERT OR UPDATE ON "crmDeals" FOR EACH ROW EXECUTE FUNCTION "veskaWorkflowEvent"('CRMDeal');
DROP TRIGGER IF EXISTS "workflowEvent" ON "contracts";
CREATE TRIGGER "workflowEvent" AFTER INSERT OR UPDATE ON "contracts" FOR EACH ROW EXECUTE FUNCTION "veskaWorkflowEvent"('Contract');
DROP TRIGGER IF EXISTS "workflowEvent" ON "vendors";
CREATE TRIGGER "workflowEvent" AFTER INSERT OR UPDATE ON "vendors" FOR EACH ROW EXECUTE FUNCTION "veskaWorkflowEvent"('Vendor');

-- ── Column name repair ────────────────────────────────────────
-- These were created without quotes, so Postgres stored them in lower case and every query
-- from settings, assets and document templates failed.
DO $$
DECLARE c record;
BEGIN
  FOR c IN SELECT * FROM (VALUES
    ('tenantSettings', 'dateFormat'),
    ('documentTemplates', 'htmlBody'), ('documentTemplates', 'isDefault'), ('generatedDocuments', 'htmlOutput'),
    ('assets', 'serialNumber'), ('assets', 'purchaseDate'), ('assets', 'purchasePrice'), ('assets', 'depreciationMethod'),
    ('assets', 'usefulLifeYears'), ('assets', 'salvageValue'), ('assets', 'assignedTo'),
    ('workflowTemplates', 'isBuiltIn')
  ) AS v(tbl, col)
  LOOP
    IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = c.tbl AND column_name = lower(c.col)) THEN
      EXECUTE format('ALTER TABLE %I RENAME COLUMN %I TO %I', c.tbl, lower(c.col), c.col);
    END IF;
  END LOOP;
END $$;
