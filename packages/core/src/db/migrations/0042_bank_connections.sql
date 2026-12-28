-- ── Bank statements ───────────────────────────────────────────
-- Every bank account shares ledger account 1000 (Cash and bank), which is where documents
-- post their payments. A line is settled when the cash entries linked to it add up to its amount.

CREATE TABLE IF NOT EXISTS "bankAccounts" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "tenantId" uuid NOT NULL REFERENCES "tenants"("id") ON DELETE CASCADE,
  "name" text NOT NULL,
  "currency" text NOT NULL,
  -- Balance at the start of this day, in cents. Older lines are not imported.
  "openingDay" date NOT NULL,
  "openingBalance" bigint NOT NULL DEFAULT 0,
  -- The journal that brought the books to that balance, if they differed.
  "openingJournalId" uuid,
  "createdBy" uuid,
  "createdAt" timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS "bankAccountsTenantIdx" ON "bankAccounts"("tenantId");

CREATE TABLE IF NOT EXISTS "bankLines" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "tenantId" uuid NOT NULL REFERENCES "tenants"("id") ON DELETE CASCADE,
  "accountId" uuid NOT NULL REFERENCES "bankAccounts"("id") ON DELETE CASCADE,
  "day" date NOT NULL,
  -- Cents. Money in is positive.
  "amount" bigint NOT NULL CHECK ("amount" <> 0),
  "description" text NOT NULL,
  "externalId" text NOT NULL,
  "status" text NOT NULL DEFAULT 'new' CHECK ("status" IN ('new', 'settled', 'ignored')),
  -- What it was settled with, and what is needed to undo that.
  "settledWith" jsonb NOT NULL DEFAULT '[]',
  "settledBy" uuid,
  "settledAt" timestamptz,
  "ruleId" uuid,
  "aiAccountCode" text,
  "createdAt" timestamptz NOT NULL DEFAULT now(),
  UNIQUE ("accountId", "externalId")
);
CREATE INDEX IF NOT EXISTS "bankLinesListIdx" ON "bankLines"("tenantId", "accountId", "status", "day" DESC);

CREATE TABLE IF NOT EXISTS "bankRules" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "tenantId" uuid NOT NULL REFERENCES "tenants"("id") ON DELETE CASCADE,
  "contains" text NOT NULL,
  "direction" text NOT NULL DEFAULT 'any' CHECK ("direction" IN ('any', 'in', 'out')),
  "accountCode" text NOT NULL,
  "createdAt" timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS "bankRulesTenantIdx" ON "bankRules"("tenantId");

-- Ledger entries can never be updated, so what a line explains is kept apart. The key lets an entry be claimed once.
CREATE TABLE IF NOT EXISTS "bankMatches" (
  "entryId" uuid PRIMARY KEY REFERENCES "ledgerEntries"("id") ON DELETE CASCADE,
  "lineId" uuid NOT NULL REFERENCES "bankLines"("id") ON DELETE CASCADE,
  "tenantId" uuid NOT NULL REFERENCES "tenants"("id") ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS "bankMatchesLineIdx" ON "bankMatches"("lineId");
CREATE INDEX IF NOT EXISTS "ledgerEntriesCashIdx" ON "ledgerEntries"("tenantId", "currency", "postedAt") WHERE "accountCode" = '1000';

-- ── Google and Microsoft sign-in ──────────────────────────────

CREATE TABLE IF NOT EXISTS "userConnections" (
  "id" text PRIMARY KEY DEFAULT gen_random_uuid()::text,
  "tenantId" text NOT NULL,
  "ownerId" text NOT NULL,
  "provider" text NOT NULL CHECK ("provider" IN ('google', 'microsoft')),
  "email" text NOT NULL,
  "mail" boolean NOT NULL DEFAULT false,
  "calendar" boolean NOT NULL DEFAULT false,
  -- Encrypted JSON with the refresh token and an access token per service.
  "tokens" text NOT NULL,
  "createdAt" timestamptz NOT NULL DEFAULT now(),
  "updatedAt" timestamptz NOT NULL DEFAULT now(),
  UNIQUE ("tenantId", "ownerId", "provider", "email")
);

ALTER TABLE "crmMailboxes" ADD COLUMN IF NOT EXISTS "connectionId" text REFERENCES "userConnections"("id") ON DELETE CASCADE;
ALTER TABLE "crmMailboxes" ALTER COLUMN "passEncrypted" DROP NOT NULL;

-- Calendars whose busy times block booking slots.
CREATE TABLE IF NOT EXISTS "crmCalendars" (
  "id" text PRIMARY KEY DEFAULT gen_random_uuid()::text,
  "tenantId" text NOT NULL,
  "ownerId" text NOT NULL,
  "name" text NOT NULL,
  "connectionId" text REFERENCES "userConnections"("id") ON DELETE CASCADE,
  -- Encrypted: a calendar feed address works like a password.
  "feedUrl" text,
  -- Used for events that carry no timezone, such as whole days.
  "timezone" text NOT NULL DEFAULT 'UTC',
  -- [[start, end], ...] in epoch milliseconds, as last read.
  "busy" jsonb NOT NULL DEFAULT '[]',
  "readAt" timestamptz,
  "triedAt" timestamptz,
  "lastError" text,
  "createdAt" timestamptz NOT NULL DEFAULT now(),
  CHECK (("connectionId" IS NULL) <> ("feedUrl" IS NULL)),
  UNIQUE ("connectionId")
);
CREATE INDEX IF NOT EXISTS "crmCalendarsOwnerIdx" ON "crmCalendars"("tenantId", "ownerId");

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['bankAccounts', 'bankLines', 'bankRules', 'bankMatches', 'userConnections', 'crmCalendars'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON %I', t || 'TenantIsolation', t);
    EXECUTE format('CREATE POLICY %I ON %I USING ("tenantId"::text = current_setting(''app.tenant_id'', true)) WITH CHECK ("tenantId"::text = current_setting(''app.tenant_id'', true))', t || 'TenantIsolation', t);
  END LOOP;
END $$;
