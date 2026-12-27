-- Two-way mailbox sync, 1:1 email sending, forecast categories and sales quotas.

CREATE TABLE IF NOT EXISTS "crmMailboxes" (
  id              TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  "tenantId"      TEXT NOT NULL,
  "ownerId"       TEXT NOT NULL,                 -- the user who connected it; only they can send from it
  email           TEXT NOT NULL,
  "displayName"   TEXT,
  "imapHost"      TEXT NOT NULL,
  "imapPort"      INTEGER NOT NULL DEFAULT 993,
  "smtpHost"      TEXT NOT NULL,
  "smtpPort"      INTEGER NOT NULL DEFAULT 465,
  username        TEXT NOT NULL,
  "passEncrypted" TEXT NOT NULL,
  active          BOOLEAN NOT NULL DEFAULT true,
  cursors         JSONB NOT NULL DEFAULT '{}',   -- { inbox: { uidValidity, lastUid }, sent: { ... } }
  "nextSyncAt"    TIMESTAMPTZ NOT NULL DEFAULT now(),
  "lastSyncAt"    TIMESTAMPTZ,
  "lastError"     TEXT,
  failures        INTEGER NOT NULL DEFAULT 0,
  synced          INTEGER NOT NULL DEFAULT 0,    -- messages logged so far
  "createdAt"     TIMESTAMPTZ NOT NULL DEFAULT now(),
  "updatedAt"     TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS "idxCrmMailboxesEmail" ON "crmMailboxes"("tenantId", lower(email));
CREATE INDEX IF NOT EXISTS "idxCrmMailboxesDue" ON "crmMailboxes"("nextSyncAt") WHERE active;

-- "externalId" is "<message id>#<contact address>", so re-reading a mailbox never logs a message twice.
ALTER TABLE "crmActivities" ADD COLUMN IF NOT EXISTS "externalId" TEXT;
ALTER TABLE "crmActivities" ADD COLUMN IF NOT EXISTS "messageId" TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS "idxCrmActivitiesExternal" ON "crmActivities"("tenantId", "externalId") WHERE "externalId" IS NOT NULL;
CREATE INDEX IF NOT EXISTS "idxCrmActivitiesMessage" ON "crmActivities"("tenantId", "messageId") WHERE "messageId" IS NOT NULL;

-- NULL means "derive from the win probability".
ALTER TABLE "crmDeals" ADD COLUMN IF NOT EXISTS "forecastCategory" TEXT;

CREATE TABLE IF NOT EXISTS "crmQuotas" (
  id           TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  "tenantId"   TEXT NOT NULL,
  "ownerId"    TEXT NOT NULL,                    -- a user id, or 'team' for the whole company
  period       TEXT NOT NULL,                    -- YYYY-MM or YYYY-Qn
  target       NUMERIC(16,2) NOT NULL,
  currency     TEXT NOT NULL DEFAULT 'USD',
  "createdAt"  TIMESTAMPTZ NOT NULL DEFAULT now(),
  "updatedAt"  TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE ("tenantId", "ownerId", period)
);
