-- Quotes (CPQ) linked to deals, public booking pages for meetings, and
-- email open/click tracking on CRM activities.

CREATE TABLE IF NOT EXISTS "crmQuotes" (
  id               TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  "tenantId"       TEXT NOT NULL,
  number           TEXT NOT NULL,
  title            TEXT,
  "dealId"         TEXT REFERENCES "crmDeals"(id) ON DELETE SET NULL,
  "contactId"      TEXT REFERENCES "crmContacts"(id) ON DELETE SET NULL,
  "companyId"      TEXT REFERENCES "crmCompanies"(id) ON DELETE SET NULL,
  status           TEXT NOT NULL DEFAULT 'draft', -- draft | sent | viewed | accepted | declined
  currency         TEXT NOT NULL DEFAULT 'USD',
  "discountPct"    NUMERIC(5,2) NOT NULL DEFAULT 0, -- whole-quote discount, applied after line discounts
  subtotal         NUMERIC(16,2) NOT NULL DEFAULT 0,
  "discountTotal"  NUMERIC(16,2) NOT NULL DEFAULT 0,
  "taxTotal"       NUMERIC(16,2) NOT NULL DEFAULT 0,
  total            NUMERIC(16,2) NOT NULL DEFAULT 0,
  "validUntil"     DATE,
  notes            TEXT,
  terms            TEXT,
  "publicToken"    TEXT NOT NULL UNIQUE DEFAULT replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', ''),
  "sentAt"         TIMESTAMPTZ,
  "viewedAt"       TIMESTAMPTZ,
  "acceptedAt"     TIMESTAMPTZ,
  "declinedAt"     TIMESTAMPTZ,
  "signerName"     TEXT,
  "signerEmail"    TEXT,
  "signerIp"       TEXT,
  "declineReason"  TEXT,
  "invoiceId"      TEXT,
  "createdBy"      TEXT,
  "createdAt"      TIMESTAMPTZ NOT NULL DEFAULT now(),
  "updatedAt"      TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE ("tenantId", number)
);
CREATE INDEX IF NOT EXISTS "idxCrmQuotesDeal" ON "crmQuotes"("tenantId", "dealId");
CREATE INDEX IF NOT EXISTS "idxCrmQuotesStatus" ON "crmQuotes"("tenantId", status);

CREATE TABLE IF NOT EXISTS "crmQuoteItems" (
  id             TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  "tenantId"     TEXT NOT NULL,
  "quoteId"      TEXT NOT NULL REFERENCES "crmQuotes"(id) ON DELETE CASCADE,
  position       INTEGER NOT NULL,
  "productId"    TEXT,               -- entityRecords Product id, optional
  sku            TEXT,
  description    TEXT NOT NULL,
  quantity       NUMERIC(14,3) NOT NULL DEFAULT 1,
  "unitPrice"    NUMERIC(14,2) NOT NULL DEFAULT 0,
  "discountPct"  NUMERIC(5,2) NOT NULL DEFAULT 0,
  "taxRate"      NUMERIC(6,4) NOT NULL DEFAULT 0, -- 0.2000 = 20%
  "lineTotal"    NUMERIC(16,2) NOT NULL DEFAULT 0, -- net of line discount, before tax
  recurring      TEXT                -- null | monthly | yearly
);
CREATE INDEX IF NOT EXISTS "idxCrmQuoteItemsQuote" ON "crmQuoteItems"("quoteId", position);

-- Public booking pages ("book a meeting with me")
CREATE TABLE IF NOT EXISTS "crmBookingPages" (
  id                TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  "tenantId"        TEXT NOT NULL,
  "publicKey"       TEXT NOT NULL UNIQUE DEFAULT replace(gen_random_uuid()::text, '-', ''),
  name              TEXT NOT NULL,
  description       TEXT,
  "ownerId"         TEXT NOT NULL,     -- whose calendar the meetings land on
  "durationMinutes" INTEGER NOT NULL DEFAULT 30 CHECK ("durationMinutes" BETWEEN 5 AND 480),
  "bufferMinutes"   INTEGER NOT NULL DEFAULT 10 CHECK ("bufferMinutes" BETWEEN 0 AND 240),
  "minNoticeHours"  INTEGER NOT NULL DEFAULT 4 CHECK ("minNoticeHours" BETWEEN 0 AND 720),
  "maxDaysAhead"    INTEGER NOT NULL DEFAULT 30 CHECK ("maxDaysAhead" BETWEEN 1 AND 180),
  -- same shape as sequence send windows
  availability      JSONB NOT NULL DEFAULT '{"days":[1,2,3,4,5],"startHour":9,"endHour":17,"timezone":"UTC"}',
  location          TEXT,              -- video link, address or phone
  active            BOOLEAN NOT NULL DEFAULT true,
  bookings          INTEGER NOT NULL DEFAULT 0,
  "createdAt"       TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS "idxCrmBookingPagesTenant" ON "crmBookingPages"("tenantId");

-- Meetings are crmActivities of type 'meeting' with dueAt = start; this index
-- serves availability lookups per owner.
CREATE INDEX IF NOT EXISTS "idxCrmActivitiesOwnerMeetings"
  ON "crmActivities"("ownerId", "dueAt") WHERE type = 'meeting' AND "completedAt" IS NULL;

-- Email tracking: activities carry metadata.trackingId; opens and clicks update them.
CREATE INDEX IF NOT EXISTS "idxCrmActivitiesTracking"
  ON "crmActivities"((metadata->>'trackingId')) WHERE metadata ? 'trackingId';
