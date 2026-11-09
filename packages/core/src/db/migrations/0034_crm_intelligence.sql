-- CRM intelligence: activity timeline, multiple pipelines, lead scoring,
-- lost reasons, stage-age tracking and public web-to-lead forms.

-- Pipelines (a tenant can run several, e.g. "New business" and "Renewals")
CREATE TABLE IF NOT EXISTS "crmPipelines" (
  id           TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  "tenantId"   TEXT NOT NULL,
  name         TEXT NOT NULL,
  industry     TEXT,
  "isDefault"  BOOLEAN NOT NULL DEFAULT false,
  "createdAt"  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS "idxCrmPipelinesTenant" ON "crmPipelines"("tenantId");

ALTER TABLE "dealStages" ADD COLUMN IF NOT EXISTS "pipelineId" TEXT REFERENCES "crmPipelines"(id) ON DELETE CASCADE;

ALTER TABLE "crmDeals" ADD COLUMN IF NOT EXISTS "pipelineId" TEXT REFERENCES "crmPipelines"(id) ON DELETE SET NULL;
ALTER TABLE "crmDeals" ADD COLUMN IF NOT EXISTS "lostReason" TEXT;
ALTER TABLE "crmDeals" ADD COLUMN IF NOT EXISTS "stageChangedAt" TIMESTAMPTZ NOT NULL DEFAULT now();
ALTER TABLE "crmDeals" ADD COLUMN IF NOT EXISTS "closedAt" TIMESTAMPTZ;
CREATE INDEX IF NOT EXISTS "idxCrmDealsPipeline" ON "crmDeals"("tenantId", "pipelineId");

ALTER TABLE "crmContacts" ADD COLUMN IF NOT EXISTS score INTEGER;
ALTER TABLE "crmContacts" ADD COLUMN IF NOT EXISTS "scoreGrade" TEXT;
ALTER TABLE "crmContacts" ADD COLUMN IF NOT EXISTS "scoredAt" TIMESTAMPTZ;
ALTER TABLE "crmContacts" ADD COLUMN IF NOT EXISTS "lifecycleStage" TEXT NOT NULL DEFAULT 'lead';
ALTER TABLE "crmContacts" ADD COLUMN IF NOT EXISTS source TEXT;
CREATE INDEX IF NOT EXISTS "idxCrmContactsEmail" ON "crmContacts"("tenantId", lower(email));

-- Activity timeline: notes, calls, emails, meetings, tasks and system events
CREATE TABLE IF NOT EXISTS "crmActivities" (
  id                TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  "tenantId"        TEXT NOT NULL,
  type              TEXT NOT NULL,   -- note | call | email | meeting | task | sms | whatsapp | stage_change | form_submission | merge
  subject           TEXT,
  body              TEXT,
  "contactId"       TEXT REFERENCES "crmContacts"(id) ON DELETE CASCADE,
  "dealId"          TEXT REFERENCES "crmDeals"(id) ON DELETE CASCADE,
  "ownerId"         TEXT,
  "dueAt"           TIMESTAMPTZ,
  "completedAt"     TIMESTAMPTZ,
  outcome           TEXT,
  "durationMinutes" INTEGER,
  metadata          JSONB NOT NULL DEFAULT '{}',
  "createdAt"       TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS "idxCrmActivitiesContact" ON "crmActivities"("tenantId", "contactId", "createdAt" DESC);
CREATE INDEX IF NOT EXISTS "idxCrmActivitiesDeal" ON "crmActivities"("tenantId", "dealId", "createdAt" DESC);
CREATE INDEX IF NOT EXISTS "idxCrmActivitiesDue" ON "crmActivities"("tenantId", "dueAt") WHERE "completedAt" IS NULL;

-- Public web-to-lead forms
CREATE TABLE IF NOT EXISTS "crmWebForms" (
  id            TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  "tenantId"    TEXT NOT NULL,
  name          TEXT NOT NULL,
  "publicKey"   TEXT NOT NULL UNIQUE DEFAULT replace(gen_random_uuid()::text, '-', ''),
  fields        JSONB NOT NULL DEFAULT '["name","email","phone","company","message"]',
  tags          JSONB NOT NULL DEFAULT '[]',
  "ownerIds"    JSONB NOT NULL DEFAULT '[]',  -- round-robin assignment pool
  "rrIndex"     INTEGER NOT NULL DEFAULT 0,
  "redirectUrl" TEXT,
  "createDeal"  BOOLEAN NOT NULL DEFAULT false,
  active        BOOLEAN NOT NULL DEFAULT true,
  submissions   INTEGER NOT NULL DEFAULT 0,
  "createdAt"   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS "idxCrmWebFormsTenant" ON "crmWebForms"("tenantId");
