-- Unify the CRM on real tables. /crm previously stored leads, contacts,
-- companies and deals as generic entityRecords while the pipeline board and
-- revenue intelligence used crmContacts/crmDeals, so the two never agreed.
-- This adds companies, links contacts and deals to them, and copies existing
-- CRM entityRecords into the tables (keeping the same ids). The original
-- entityRecords rows are left untouched so the copy is non-destructive.

CREATE TABLE IF NOT EXISTS "crmCompanies" (
  id               TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  "tenantId"       TEXT NOT NULL,
  name             TEXT NOT NULL,
  domain           TEXT,
  website          TEXT,
  industry         TEXT,
  "employeeCount"  INTEGER,
  revenue          NUMERIC(16,2),
  phone            TEXT,
  address          TEXT,
  city             TEXT,
  country          TEXT,
  tags             JSONB NOT NULL DEFAULT '[]',
  notes            TEXT,
  "ownerId"        TEXT,
  "createdAt"      TIMESTAMPTZ NOT NULL DEFAULT now(),
  "updatedAt"      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS "idxCrmCompaniesTenant" ON "crmCompanies"("tenantId");
CREATE INDEX IF NOT EXISTS "idxCrmCompaniesDomain" ON "crmCompanies"("tenantId", lower(domain));

ALTER TABLE "crmContacts" ADD COLUMN IF NOT EXISTS "companyId" TEXT REFERENCES "crmCompanies"(id) ON DELETE SET NULL;
ALTER TABLE "crmContacts" ADD COLUMN IF NOT EXISTS "leadStatus" TEXT NOT NULL DEFAULT 'new'; -- new | contacted | qualified | unqualified | lost
CREATE INDEX IF NOT EXISTS "idxCrmContactsCompany" ON "crmContacts"("tenantId", "companyId");
CREATE INDEX IF NOT EXISTS "idxCrmContactsLifecycle" ON "crmContacts"("tenantId", "lifecycleStage");

-- Optional per-deal override of the stage probability (used by the forecast).
ALTER TABLE "crmDeals" ADD COLUMN IF NOT EXISTS probability INTEGER CHECK (probability BETWEEN 0 AND 100);
ALTER TABLE "crmDeals" ADD COLUMN IF NOT EXISTS "companyId" TEXT REFERENCES "crmCompanies"(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS "idxCrmDealsCompany" ON "crmDeals"("tenantId", "companyId");
CREATE INDEX IF NOT EXISTS "idxCrmDealsContact" ON "crmDeals"("tenantId", "contactId");

-- 0034 defaulted lifecycleStage to 'lead', which turned every pre-existing
-- contact into a lead. Only web-form captures are leads by default.
-- Guarded on the old default so a re-run never demotes real leads.
DO $$
BEGIN
  IF (SELECT column_default FROM information_schema.columns
      WHERE table_name = 'crmContacts' AND column_name = 'lifecycleStage') LIKE '%lead%' THEN
    UPDATE "crmContacts" SET "lifecycleStage" = 'contact'
      WHERE "lifecycleStage" = 'lead' AND source IS DISTINCT FROM 'web_form';
    ALTER TABLE "crmContacts" ALTER COLUMN "lifecycleStage" SET DEFAULT 'contact';
  END IF;
END $$;

-- ── Copy generic CRM records into the tables ──────────────────

INSERT INTO "crmCompanies" (id, "tenantId", name, website, domain, industry, "employeeCount", revenue, address, city, notes, "createdAt", "updatedAt")
SELECT r.id::text, r."tenantId"::text, COALESCE(NULLIF(r.data->>'name', ''), 'Unnamed company'),
  r.data->>'website',
  lower(substring(r.data->>'website' from '^(?:[a-zA-Z]+://)?(?:www\.)?([^/:?#]+)')),
  r.data->>'industry',
  CASE WHEN COALESCE(r.data->>'employee_count', r.data->>'size') ~ '^\d+$' THEN COALESCE(r.data->>'employee_count', r.data->>'size')::int END,
  CASE WHEN r.data->>'revenue' ~ '^\d+(\.\d+)?$' THEN (r.data->>'revenue')::numeric END,
  r.data->>'address', r.data->>'city', r.data->>'notes', r."createdAt", r."updatedAt"
FROM "entityRecords" r
WHERE r."entityType" = 'Company' AND r."deletedAt" IS NULL
ON CONFLICT (id) DO NOTHING;

INSERT INTO "crmContacts" (id, "tenantId", name, email, phone, company, "companyId", title, notes, "ownerId", source, "lifecycleStage", "leadStatus", "createdAt", "updatedAt")
SELECT r.id::text, r."tenantId"::text,
  COALESCE(NULLIF(r.data->>'name', ''), NULLIF(trim(concat_ws(' ', r.data->>'first_name', r.data->>'last_name')), ''), r.data->>'email', 'Unnamed'),
  r.data->>'email', r.data->>'phone',
  COALESCE(r.data->>'company', co.name), co.id, r.data->>'title', r.data->>'notes', r.data->>'assigned_to', r.data->>'source',
  CASE WHEN r."entityType" = 'Lead' AND COALESCE(r.data->>'status', 'new') <> 'qualified' THEN 'lead' ELSE 'contact' END,
  COALESCE(r.data->>'status', 'new'),
  r."createdAt", r."updatedAt"
FROM "entityRecords" r
LEFT JOIN "crmCompanies" co ON co.id = r.data->>'company_id' AND co."tenantId" = r."tenantId"::text
WHERE r."entityType" IN ('Contact', 'Lead') AND r."deletedAt" IS NULL
ON CONFLICT (id) DO NOTHING;

-- Tenants with legacy deals but no stages get the legacy six-stage pipeline.
INSERT INTO "dealStages" ("tenantId", name, "order", probability, color)
SELECT t."tenantId", s.name, s.ord, s.prob, s.color
FROM (SELECT DISTINCT "tenantId"::text AS "tenantId" FROM "entityRecords" WHERE "entityType" = 'Deal' AND "deletedAt" IS NULL) t
CROSS JOIN (VALUES
  ('Prospecting', 0, 10, '#94a3b8'), ('Qualification', 1, 25, '#60a5fa'), ('Proposal', 2, 50, '#818cf8'),
  ('Negotiation', 3, 75, '#f59e0b'), ('Closed won', 4, 100, '#22c55e'), ('Closed lost', 5, 0, '#ef4444')
) AS s(name, ord, prob, color)
WHERE NOT EXISTS (SELECT 1 FROM "dealStages" d WHERE d."tenantId" = t."tenantId");

INSERT INTO "crmDeals" (id, "tenantId", title, value, probability, "stageId", "contactId", "companyId", "ownerId", "expectedCloseDate", status, notes, "createdAt", "updatedAt", "closedAt")
SELECT r.id::text, r."tenantId"::text, COALESCE(NULLIF(r.data->>'name', ''), 'Untitled deal'),
  CASE WHEN r.data->>'value' ~ '^-?\d+(\.\d+)?$' THEN (r.data->>'value')::numeric ELSE 0 END,
  CASE WHEN r.data->>'probability' ~ '^\d{1,3}$' AND (r.data->>'probability')::int <= 100 THEN (r.data->>'probability')::int END,
  st.id, ct.id, co.id, r.data->>'assigned_to',
  CASE WHEN r.data->>'close_date' ~ '^\d{4}-\d{2}-\d{2}' THEN left(r.data->>'close_date', 10)::date END,
  CASE
    WHEN r.data->>'status' IN ('won', 'lost') THEN r.data->>'status'
    WHEN r.data->>'stage' = 'closed_won' THEN 'won'
    WHEN r.data->>'stage' = 'closed_lost' THEN 'lost'
    ELSE 'open'
  END,
  r.data->>'notes', r."createdAt", r."updatedAt",
  CASE WHEN r.data->>'status' IN ('won', 'lost') OR r.data->>'stage' IN ('closed_won', 'closed_lost') THEN r."updatedAt" END
FROM "entityRecords" r
LEFT JOIN LATERAL (
  SELECT d.id FROM "dealStages" d
  WHERE d."tenantId" = r."tenantId"::text
    AND regexp_replace(lower(d.name), '[^a-z0-9]+', '_', 'g') = COALESCE(r.data->>'stage', 'prospecting')
  ORDER BY d."pipelineId" NULLS FIRST LIMIT 1
) st ON true
LEFT JOIN "crmContacts" ct ON ct.id = r.data->>'contact_id' AND ct."tenantId" = r."tenantId"::text
LEFT JOIN "crmCompanies" co ON co.id = r.data->>'company_id' AND co."tenantId" = r."tenantId"::text
WHERE r."entityType" = 'Deal' AND r."deletedAt" IS NULL
ON CONFLICT (id) DO NOTHING;
