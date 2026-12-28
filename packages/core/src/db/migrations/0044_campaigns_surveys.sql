-- Audience segments, email campaigns with an opt-out list, and customer surveys.

CREATE TABLE IF NOT EXISTS "crmSegments" (
  "id" text PRIMARY KEY DEFAULT gen_random_uuid()::text,
  "tenantId" text NOT NULL,
  "name" text NOT NULL,
  "match" text NOT NULL DEFAULT 'all' CHECK ("match" IN ('all', 'any')),
  "rules" jsonb NOT NULL,
  "createdAt" timestamptz NOT NULL DEFAULT now(),
  "updatedAt" timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS "crmSegmentsTenantIdx" ON "crmSegments"("tenantId");

-- Kept by address, not by contact, so it survives deleting, merging and importing contacts.
CREATE TABLE IF NOT EXISTS "crmEmailOptOuts" (
  "tenantId" text NOT NULL,
  "email" text NOT NULL CHECK ("email" = lower("email")),
  "source" text NOT NULL DEFAULT 'manual',
  "createdAt" timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY ("tenantId", "email")
);

CREATE TABLE IF NOT EXISTS "crmSurveys" (
  "id" text PRIMARY KEY DEFAULT gen_random_uuid()::text,
  "tenantId" text NOT NULL,
  "name" text NOT NULL,
  "kind" text NOT NULL CHECK ("kind" IN ('nps', 'csat')),
  "question" text NOT NULL,
  "followUp" text NOT NULL DEFAULT 'What is the main reason for your score?',
  "thanks" text NOT NULL DEFAULT 'Thank you for your feedback.',
  "afterTicket" boolean NOT NULL DEFAULT false,
  "afterTicketSince" timestamptz,
  "waitDays" integer NOT NULL DEFAULT 30 CHECK ("waitDays" BETWEEN 0 AND 730),
  "active" boolean NOT NULL DEFAULT true,
  "createdAt" timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS "crmSurveysTenantIdx" ON "crmSurveys"("tenantId");

CREATE TABLE IF NOT EXISTS "crmCampaigns" (
  "id" text PRIMARY KEY DEFAULT gen_random_uuid()::text,
  "tenantId" text NOT NULL,
  "name" text NOT NULL,
  "subject" text NOT NULL,
  "subjectB" text,
  "body" text NOT NULL,
  "address" text NOT NULL DEFAULT '',
  -- Said explicitly: a missing segment must never mean "everyone".
  "audience" text NOT NULL DEFAULT 'segment' CHECK ("audience" IN ('all', 'segment')),
  "segmentId" text REFERENCES "crmSegments"("id") ON DELETE SET NULL,
  "surveyId" text REFERENCES "crmSurveys"("id") ON DELETE SET NULL,
  "status" text NOT NULL DEFAULT 'draft' CHECK ("status" IN ('draft', 'scheduled', 'sending', 'sent', 'stopped')),
  "error" text,
  "scheduledAt" timestamptz,
  "startedAt" timestamptz,
  "finishedAt" timestamptz,
  "createdBy" text,
  "createdAt" timestamptz NOT NULL DEFAULT now(),
  "updatedAt" timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS "crmCampaignsTenantIdx" ON "crmCampaigns"("tenantId", "createdAt" DESC);
CREATE INDEX IF NOT EXISTS "crmCampaignsRunIdx" ON "crmCampaigns"("status") WHERE "status" IN ('scheduled', 'sending');

CREATE TABLE IF NOT EXISTS "crmCampaignRecipients" (
  "id" text PRIMARY KEY DEFAULT gen_random_uuid()::text,
  "tenantId" text NOT NULL,
  "campaignId" text NOT NULL REFERENCES "crmCampaigns"("id") ON DELETE CASCADE,
  "contactId" text NOT NULL REFERENCES "crmContacts"("id") ON DELETE CASCADE,
  "email" text NOT NULL,
  "variant" text NOT NULL DEFAULT 'a' CHECK ("variant" IN ('a', 'b')),
  "status" text NOT NULL DEFAULT 'pending' CHECK ("status" IN ('pending', 'sending', 'sent', 'failed', 'skipped')),
  "claimedAt" timestamptz,
  "sentAt" timestamptz,
  "openedAt" timestamptz,
  "clickedAt" timestamptz,
  "unsubscribedAt" timestamptz,
  UNIQUE ("campaignId", "email")
);
CREATE INDEX IF NOT EXISTS "crmCampaignRecipientsStatusIdx" ON "crmCampaignRecipients"("campaignId", "status");
CREATE INDEX IF NOT EXISTS "crmCampaignRecipientsContactIdx" ON "crmCampaignRecipients"("contactId");

CREATE TABLE IF NOT EXISTS "crmSurveyAnswers" (
  "id" text PRIMARY KEY DEFAULT gen_random_uuid()::text,
  "tenantId" text NOT NULL,
  "surveyId" text NOT NULL REFERENCES "crmSurveys"("id") ON DELETE CASCADE,
  "contactId" text REFERENCES "crmContacts"("id") ON DELETE CASCADE,
  "campaignId" text REFERENCES "crmCampaigns"("id") ON DELETE SET NULL,
  "ticketId" text,
  "email" text NOT NULL,
  "score" integer CHECK ("score" BETWEEN 0 AND 10),
  "comment" text,
  "sentAt" timestamptz NOT NULL DEFAULT now(),
  "answeredAt" timestamptz
);
CREATE UNIQUE INDEX IF NOT EXISTS "crmSurveyAnswersTicketIdx" ON "crmSurveyAnswers"("surveyId", "ticketId") WHERE "ticketId" IS NOT NULL;
CREATE INDEX IF NOT EXISTS "crmSurveyAnswersSurveyIdx" ON "crmSurveyAnswers"("surveyId", "answeredAt" DESC);
CREATE INDEX IF NOT EXISTS "crmSurveyAnswersEmailIdx" ON "crmSurveyAnswers"("tenantId", "email", "sentAt" DESC);
CREATE INDEX IF NOT EXISTS "crmSurveyAnswersContactIdx" ON "crmSurveyAnswers"("contactId");

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['crmSegments', 'crmEmailOptOuts', 'crmSurveys', 'crmCampaigns', 'crmCampaignRecipients', 'crmSurveyAnswers'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON %I', t || 'TenantIsolation', t);
    EXECUTE format('CREATE POLICY %I ON %I USING ("tenantId"::text = current_setting(''app.tenant_id'', true)) WITH CHECK ("tenantId"::text = current_setting(''app.tenant_id'', true))', t || 'TenantIsolation', t);
  END LOOP;
END $$;
