-- Calling through Twilio, and an AI chat for the company's website.

CREATE TABLE IF NOT EXISTS "crmPhoneLines" (
  "tenantId" text PRIMARY KEY,
  "accountSid" text NOT NULL,
  "tokenEncrypted" text NOT NULL,
  "number" text NOT NULL,
  -- Digits put in front of numbers that were saved without a country code.
  "countryCode" text NOT NULL,
  "webhookKey" text NOT NULL UNIQUE,
  "record" boolean NOT NULL DEFAULT false,
  "answer" boolean NOT NULL DEFAULT false,
  -- Rings for incoming calls when the caller has no owner with a phone.
  "forwardTo" text,
  "language" text NOT NULL DEFAULT 'en-US',
  "recordNotice" text NOT NULL,
  "greeting" text NOT NULL,
  "updatedAt" timestamptz NOT NULL DEFAULT now()
);

-- The phone a person answers. userId is the identity id, like the owners of contacts and deals.
CREATE TABLE IF NOT EXISTS "crmUserPhones" (
  "tenantId" text NOT NULL,
  "userId" text NOT NULL,
  "phone" text NOT NULL,
  PRIMARY KEY ("tenantId", "userId")
);

CREATE TABLE IF NOT EXISTS "crmCalls" (
  "id" text PRIMARY KEY DEFAULT gen_random_uuid()::text,
  "tenantId" text NOT NULL,
  "contactId" text REFERENCES "crmContacts"("id") ON DELETE CASCADE,
  "dealId" text REFERENCES "crmDeals"("id") ON DELETE SET NULL,
  "userId" text,
  "direction" text NOT NULL CHECK ("direction" IN ('out', 'in')),
  "number" text NOT NULL,
  "providerId" text UNIQUE,
  "status" text NOT NULL DEFAULT 'dialing'
    CHECK ("status" IN ('dialing', 'ringing', 'talking', 'completed', 'no_answer', 'busy', 'canceled', 'failed', 'missed', 'voicemail')),
  "error" text,
  "startedAt" timestamptz NOT NULL DEFAULT now(),
  "answeredAt" timestamptz,
  "endedAt" timestamptz,
  "seconds" integer NOT NULL DEFAULT 0,
  "activityId" text REFERENCES "crmActivities"("id") ON DELETE SET NULL,
  "recordingId" text,
  -- none, waiting, working, done, failed
  "transcriptState" text NOT NULL DEFAULT 'none',
  "transcriptTries" integer NOT NULL DEFAULT 0,
  "transcriptAt" timestamptz,
  "transcript" text,
  "summary" text
);
CREATE INDEX IF NOT EXISTS "crmCallsTenantIdx" ON "crmCalls"("tenantId", "startedAt" DESC);
CREATE INDEX IF NOT EXISTS "crmCallsContactIdx" ON "crmCalls"("contactId");
CREATE INDEX IF NOT EXISTS "crmCallsOpenIdx" ON "crmCalls"("startedAt") WHERE "endedAt" IS NULL;
CREATE INDEX IF NOT EXISTS "crmCallsTranscriptIdx" ON "crmCalls"("transcriptAt") WHERE "transcriptState" IN ('waiting', 'working');

CREATE TABLE IF NOT EXISTS "chatWidgets" (
  "id" text PRIMARY KEY DEFAULT gen_random_uuid()::text,
  "tenantId" text NOT NULL,
  "publicKey" text NOT NULL UNIQUE,
  "name" text NOT NULL,
  "title" text NOT NULL,
  "greeting" text NOT NULL,
  "color" text NOT NULL DEFAULT '#4f46e5',
  "active" boolean NOT NULL DEFAULT true,
  "ai" boolean NOT NULL DEFAULT true,
  -- What the AI may tell visitors: this text, and published articles in these categories. Nothing else.
  "about" text NOT NULL DEFAULT '',
  "categoryIds" jsonb NOT NULL DEFAULT '[]',
  "bookingPageId" text REFERENCES "crmBookingPages"("id") ON DELETE SET NULL,
  "dailyLimit" integer NOT NULL DEFAULT 300,
  -- Websites that may show the chat. Empty means any.
  "domains" jsonb NOT NULL DEFAULT '[]',
  "createdAt" timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS "chatWidgetsTenantIdx" ON "chatWidgets"("tenantId");

CREATE TABLE IF NOT EXISTS "chatSessions" (
  "id" text PRIMARY KEY DEFAULT gen_random_uuid()::text,
  "tenantId" text NOT NULL,
  "widgetId" text NOT NULL REFERENCES "chatWidgets"("id") ON DELETE CASCADE,
  -- Hash of the token that the visitor's browser holds.
  "tokenHash" text NOT NULL UNIQUE,
  "contactId" text REFERENCES "crmContacts"("id") ON DELETE CASCADE,
  "activityId" text REFERENCES "crmActivities"("id") ON DELETE SET NULL,
  -- ai: the AI answers. waiting: a person is needed. human: a person took over. closed: done.
  "status" text NOT NULL DEFAULT 'ai' CHECK ("status" IN ('ai', 'waiting', 'human', 'closed')),
  "userId" text,
  "name" text,
  "email" text,
  "phone" text,
  "page" text,
  "seenAt" timestamptz NOT NULL DEFAULT now(),
  "updatedAt" timestamptz NOT NULL DEFAULT now(),
  "createdAt" timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS "chatSessionsTenantIdx" ON "chatSessions"("tenantId", "updatedAt" DESC);
CREATE INDEX IF NOT EXISTS "chatSessionsContactIdx" ON "chatSessions"("contactId");

CREATE TABLE IF NOT EXISTS "chatMessages" (
  "id" bigserial PRIMARY KEY,
  "tenantId" text NOT NULL,
  "sessionId" text NOT NULL REFERENCES "chatSessions"("id") ON DELETE CASCADE,
  "from" text NOT NULL CHECK ("from" IN ('visitor', 'ai', 'team')),
  "text" text NOT NULL,
  "userId" text,
  "createdAt" timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS "chatMessagesSessionIdx" ON "chatMessages"("sessionId", "id");
CREATE INDEX IF NOT EXISTS "chatMessagesTenantDayIdx" ON "chatMessages"("tenantId", "createdAt") WHERE "from" = 'ai';

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['crmPhoneLines', 'crmUserPhones', 'crmCalls', 'chatWidgets', 'chatSessions', 'chatMessages'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON %I', t || 'TenantIsolation', t);
    EXECUTE format('CREATE POLICY %I ON %I USING ("tenantId"::text = current_setting(''app.tenant_id'', true)) WITH CHECK ("tenantId"::text = current_setting(''app.tenant_id'', true))', t || 'TenantIsolation', t);
  END LOOP;
END $$;
