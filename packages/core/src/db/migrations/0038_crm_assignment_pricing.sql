-- Lead assignment rules (territories) and customer price lists on quotes.

-- Rules are evaluated in priority order; the first whose conditions all match
-- assigns the record to the next owner in its round-robin pool.
CREATE TABLE IF NOT EXISTS "crmAssignmentRules" (
  id           TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  "tenantId"   TEXT NOT NULL,
  name         TEXT NOT NULL,
  priority     INTEGER NOT NULL DEFAULT 100, -- lower runs first
  active       BOOLEAN NOT NULL DEFAULT true,
  -- [{ "field": "country", "op": "in", "value": ["IN", "India"] }, ...]; empty = catch-all
  conditions   JSONB NOT NULL DEFAULT '[]',
  "ownerIds"   JSONB NOT NULL DEFAULT '[]',
  "rrIndex"    INTEGER NOT NULL DEFAULT 0,
  matches      INTEGER NOT NULL DEFAULT 0,
  "createdAt"  TIMESTAMPTZ NOT NULL DEFAULT now(),
  "updatedAt"  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS "idxCrmAssignmentRulesTenant" ON "crmAssignmentRules"("tenantId", priority) WHERE active;

-- Location fields used by territory rules.
ALTER TABLE "crmContacts" ADD COLUMN IF NOT EXISTS country TEXT;
ALTER TABLE "crmContacts" ADD COLUMN IF NOT EXISTS region TEXT;

-- Customer-specific pricing: a company can be on a price list, and a quote
-- records which list priced it.
ALTER TABLE "crmCompanies" ADD COLUMN IF NOT EXISTS "priceListId" TEXT REFERENCES "priceLists"(id) ON DELETE SET NULL;
ALTER TABLE "crmQuotes" ADD COLUMN IF NOT EXISTS "priceListId" TEXT REFERENCES "priceLists"(id) ON DELETE SET NULL;
