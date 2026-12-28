-- Customer subscriptions with recurring revenue, customer health, and undeliverable addresses.

CREATE TABLE IF NOT EXISTS "crmSubscriptions" (
  "id" text PRIMARY KEY DEFAULT gen_random_uuid()::text,
  "tenantId" text NOT NULL,
  "contactId" text REFERENCES "crmContacts"("id") ON DELETE SET NULL,
  "companyId" text REFERENCES "crmCompanies"("id") ON DELETE SET NULL,
  "name" text NOT NULL,
  "quantity" numeric(14, 3) NOT NULL DEFAULT 1 CHECK ("quantity" > 0),
  "unitPrice" numeric(14, 2) NOT NULL CHECK ("unitPrice" >= 0),
  "currency" text NOT NULL DEFAULT 'USD',
  "interval" text NOT NULL CHECK ("interval" IN ('weekly', 'monthly', 'quarterly', 'annually')),
  "status" text NOT NULL DEFAULT 'active' CHECK ("status" IN ('upcoming', 'active', 'paused', 'canceled')),
  "startOn" date NOT NULL,
  "termMonths" integer CHECK ("termMonths" BETWEEN 1 AND 120),
  "renewsOn" date,
  "autoRenew" boolean NOT NULL DEFAULT true,
  "noticeDays" integer NOT NULL DEFAULT 30 CHECK ("noticeDays" BETWEEN 0 AND 365),
  "noticedFor" date,
  "cancelOn" date,
  "canceledOn" date,
  "cancelReason" text,
  "ownerId" text,
  "recurringInvoiceId" uuid REFERENCES "recurringInvoices"("id") ON DELETE SET NULL,
  "quoteItemId" text,
  "notes" text,
  "createdAt" timestamptz NOT NULL DEFAULT now(),
  "updatedAt" timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS "crmSubscriptionsTenantIdx" ON "crmSubscriptions"("tenantId", "status");
CREATE INDEX IF NOT EXISTS "crmSubscriptionsContactIdx" ON "crmSubscriptions"("contactId");
CREATE INDEX IF NOT EXISTS "crmSubscriptionsCompanyIdx" ON "crmSubscriptions"("companyId");
-- One subscription for each line of an accepted quote.
CREATE UNIQUE INDEX IF NOT EXISTS "crmSubscriptionsQuoteIdx" ON "crmSubscriptions"("tenantId", "quoteItemId") WHERE "quoteItemId" IS NOT NULL;

-- Every change of the monthly value. All revenue figures come from here, so the past never changes.
CREATE TABLE IF NOT EXISTS "crmSubscriptionEvents" (
  "id" bigserial PRIMARY KEY,
  "tenantId" text NOT NULL,
  "subscriptionId" text NOT NULL REFERENCES "crmSubscriptions"("id") ON DELETE CASCADE,
  "day" date NOT NULL,
  "kind" text NOT NULL CHECK ("kind" IN ('started', 'changed', 'paused', 'resumed', 'renewed', 'canceled')),
  "mrr" numeric(14, 4) NOT NULL,
  "previous" numeric(14, 4) NOT NULL DEFAULT 0,
  "currency" text NOT NULL,
  "note" text,
  "createdAt" timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS "crmSubscriptionEventsSubIdx" ON "crmSubscriptionEvents"("subscriptionId", "id");
CREATE INDEX IF NOT EXISTS "crmSubscriptionEventsTenantIdx" ON "crmSubscriptionEvents"("tenantId", "day");

CREATE TABLE IF NOT EXISTS "crmCustomerHealth" (
  "tenantId" text NOT NULL,
  "customerKey" text NOT NULL,
  "contactId" text REFERENCES "crmContacts"("id") ON DELETE CASCADE,
  "companyId" text REFERENCES "crmCompanies"("id") ON DELETE CASCADE,
  "score" integer NOT NULL,
  "level" text NOT NULL CHECK ("level" IN ('good', 'watch', 'risk')),
  "factors" jsonb NOT NULL DEFAULT '[]',
  "changedAt" timestamptz NOT NULL DEFAULT now(),
  "updatedAt" timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY ("tenantId", "customerKey")
);
CREATE INDEX IF NOT EXISTS "crmCustomerHealthContactIdx" ON "crmCustomerHealth"("contactId");
CREATE INDEX IF NOT EXISTS "crmCustomerHealthCompanyIdx" ON "crmCustomerHealth"("companyId");

ALTER TABLE "crmEmailOptOuts" ADD COLUMN IF NOT EXISTS "detail" text;
ALTER TABLE "crmCampaignRecipients" ADD COLUMN IF NOT EXISTS "bouncedAt" timestamptz;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['crmSubscriptions', 'crmSubscriptionEvents', 'crmCustomerHealth'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON %I', t || 'TenantIsolation', t);
    EXECUTE format('CREATE POLICY %I ON %I USING ("tenantId"::text = current_setting(''app.tenant_id'', true)) WITH CHECK ("tenantId"::text = current_setting(''app.tenant_id'', true))', t || 'TenantIsolation', t);
  END LOOP;
END $$;
