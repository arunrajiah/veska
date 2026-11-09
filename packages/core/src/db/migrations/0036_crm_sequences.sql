-- Sales sequences (cadences): multi-step email, WhatsApp, SMS, call and task
-- follow-ups that run on a schedule inside a send window and stop
-- automatically when the contact replies or opts out.

CREATE TABLE IF NOT EXISTS "crmSequences" (
  id               TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  "tenantId"       TEXT NOT NULL,
  name             TEXT NOT NULL,
  description      TEXT,
  active           BOOLEAN NOT NULL DEFAULT true,
  "stopOnReply"    BOOLEAN NOT NULL DEFAULT true,
  "stopOnMeeting"  BOOLEAN NOT NULL DEFAULT true,
  -- { "days": [1,2,3,4,5], "startHour": 9, "endHour": 17, "timezone": "UTC" }
  "sendWindow"     JSONB NOT NULL DEFAULT '{"days":[1,2,3,4,5],"startHour":9,"endHour":17,"timezone":"UTC"}',
  "createdBy"      TEXT,
  "createdAt"      TIMESTAMPTZ NOT NULL DEFAULT now(),
  "updatedAt"      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS "idxCrmSequencesTenant" ON "crmSequences"("tenantId");

CREATE TABLE IF NOT EXISTS "crmSequenceSteps" (
  id            TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  "tenantId"    TEXT NOT NULL,
  "sequenceId"  TEXT NOT NULL REFERENCES "crmSequences"(id) ON DELETE CASCADE,
  position      INTEGER NOT NULL,           -- 0-based order
  type          TEXT NOT NULL,              -- email | whatsapp | sms | call | task
  "delayDays"   NUMERIC(6,2) NOT NULL DEFAULT 0, -- wait after the previous step (or enrollment)
  subject       TEXT,
  body          TEXT,
  "createdAt"   TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE ("sequenceId", position)
);

CREATE TABLE IF NOT EXISTS "crmSequenceEnrollments" (
  id               TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  "tenantId"       TEXT NOT NULL,
  "sequenceId"     TEXT NOT NULL REFERENCES "crmSequences"(id) ON DELETE CASCADE,
  "contactId"      TEXT NOT NULL REFERENCES "crmContacts"(id) ON DELETE CASCADE,
  "dealId"         TEXT REFERENCES "crmDeals"(id) ON DELETE SET NULL,
  "ownerId"        TEXT,
  status           TEXT NOT NULL DEFAULT 'active', -- active | paused | completed | stopped
  "currentStep"    INTEGER NOT NULL DEFAULT 0,
  "nextRunAt"      TIMESTAMPTZ,
  "stoppedReason"  TEXT,                            -- replied | meeting_booked | do_not_contact | missing_email | missing_phone | delivery_failed | manual
  "stepsSent"      INTEGER NOT NULL DEFAULT 0,
  failures         INTEGER NOT NULL DEFAULT 0,      -- consecutive delivery failures; stops at 3
  "enrolledAt"     TIMESTAMPTZ NOT NULL DEFAULT now(),
  "finishedAt"     TIMESTAMPTZ,
  "updatedAt"      TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- A contact can only be active once per sequence.
CREATE UNIQUE INDEX IF NOT EXISTS "uqCrmEnrollmentActive"
  ON "crmSequenceEnrollments"("sequenceId", "contactId") WHERE status IN ('active', 'paused');
CREATE INDEX IF NOT EXISTS "idxCrmEnrollmentsDue"
  ON "crmSequenceEnrollments"("nextRunAt") WHERE status = 'active';
CREATE INDEX IF NOT EXISTS "idxCrmEnrollmentsContact"
  ON "crmSequenceEnrollments"("tenantId", "contactId");

-- Opt-out flag honoured by sequences (set by the unsubscribe link or manually).
ALTER TABLE "crmContacts" ADD COLUMN IF NOT EXISTS "doNotContact" BOOLEAN NOT NULL DEFAULT false;
