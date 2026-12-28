-- ── Ledger posting ────────────────────────────────────────────
-- Invoices, vendor bills, expenses and payroll post to the ledger from triggers, in the same
-- transaction as the change itself, so no code path can move money without a journal entry.
-- Each change compares what a document should have posted with what it has posted and writes
-- the difference. Entries are never edited: a void or a correction is a new journal.

-- Rows written before this migration all came from "mark as paid", so they count as automatic.
ALTER TABLE "ledgerEntries" ADD COLUMN IF NOT EXISTS "source" text NOT NULL DEFAULT 'auto';
ALTER TABLE "ledgerEntries" ALTER COLUMN "source" SET DEFAULT 'manual';
CREATE INDEX IF NOT EXISTS "ledgerEntriesReferenceIdx" ON "ledgerEntries"("tenantId", "referenceId");

-- Accounts added or renamed by the tenant. The standard chart lives in the application.
CREATE TABLE IF NOT EXISTS "ledgerAccounts" (
  "tenantId" uuid NOT NULL REFERENCES "tenants"("id") ON DELETE CASCADE,
  "code" text NOT NULL,
  "name" text NOT NULL,
  "type" text NOT NULL CHECK ("type" IN ('asset', 'liability', 'equity', 'income', 'expense')),
  "createdAt" timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY ("tenantId", "code")
);

CREATE TABLE IF NOT EXISTS "ledgerSettings" (
  "tenantId" uuid PRIMARY KEY REFERENCES "tenants"("id") ON DELETE CASCADE,
  -- Nothing can be posted on or before this day.
  "closedThrough" date,
  "updatedAt" timestamptz NOT NULL DEFAULT now()
);

/* Text to cents. Anything that is not a plain number counts as nothing, so bad data never blocks a save. */
CREATE OR REPLACE FUNCTION "veskaCents"(v text) RETURNS bigint LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE WHEN v ~ '^\s*-?\d{1,13}(\.\d+)?\s*$' THEN round(v::numeric * 100)::bigint END
$$;

CREATE OR REPLACE FUNCTION "veskaDay"(VARIADIC candidates text[]) RETURNS date LANGUAGE plpgsql STABLE SET timezone = 'UTC' AS $$
DECLARE v text;
BEGIN
  FOREACH v IN ARRAY candidates LOOP
    IF v ~ '^\d{4}-\d{2}-\d{2}' THEN
      BEGIN
        RETURN substr(v, 1, 10)::date;
      EXCEPTION WHEN others THEN NULL;
      END;
    END IF;
  END LOOP;
  RETURN current_date;
END $$;

/* Writes one balanced journal. Lines are {"account code": cents}, debits positive. */
CREATE OR REPLACE FUNCTION "veskaPostJournal"(
  tenant uuid, ref_type text, ref_id uuid, cur text, on_day date, descr text, who uuid, lines jsonb
) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public SET timezone = 'UTC' AS $$
DECLARE
  journal uuid := gen_random_uuid();
  day date := on_day;
  closed date;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM jsonb_each_text(lines) l WHERE l.value::bigint <> 0) THEN RETURN; END IF;
  IF (SELECT sum(l.value::bigint) FROM jsonb_each_text(lines) l) <> 0 THEN
    RAISE EXCEPTION 'Journal for % % does not balance: %', ref_type, ref_id, lines;
  END IF;
  SELECT s."closedThrough" INTO closed FROM "ledgerSettings" s WHERE s."tenantId" = tenant;
  IF closed IS NOT NULL AND day <= closed THEN day := greatest(closed + 1, current_date); END IF;
  INSERT INTO "ledgerEntries" ("tenantId", "journalId", "accountCode", "debitAmount", "creditAmount", "currency", "description",
    "referenceType", "referenceId", "postedAt", "periodYear", "periodMonth", "createdBy", "source")
  SELECT tenant, journal, l.key, greatest(l.value::bigint, 0)::text, greatest(-l.value::bigint, 0)::text, cur, descr,
    ref_type, ref_id, day + interval '12 hours', to_char(day, 'YYYY'), to_char(day, 'MM'), who, 'auto'
  FROM jsonb_each_text(lines) l WHERE l.value::bigint <> 0;
END $$;

/*
  Brings the ledger in line with `target` for one document. The cash part is its own journal
  against `contra` (receivables or payables), dated when the money moved.
*/
CREATE OR REPLACE FUNCTION "veskaSyncLedger"(
  tenant uuid, ref_type text, ref_id uuid, cur text, target jsonb, contra text,
  document_day date, cash_day date, descr text, who uuid
) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public SET timezone = 'UTC' AS $$
DECLARE
  c text;
  delta jsonb;
  cash bigint;
  first_time boolean;
BEGIN
  FOR c IN
    SELECT cur UNION SELECT DISTINCT e."currency" FROM "ledgerEntries" e
    WHERE e."tenantId" = tenant AND e."referenceId" = ref_id AND e."referenceType" = ref_type AND e."source" = 'auto'
  LOOP
    WITH posted AS (
      SELECT e."accountCode" AS code, sum(e."debitAmount"::bigint - e."creditAmount"::bigint) AS amount
      FROM "ledgerEntries" e
      WHERE e."tenantId" = tenant AND e."referenceId" = ref_id AND e."referenceType" = ref_type
        AND e."source" = 'auto' AND e."currency" = c
      GROUP BY 1
    ), wanted AS (
      SELECT t.key AS code, t.value::bigint AS amount FROM jsonb_each_text(target) t WHERE c = cur
    )
    SELECT COALESCE(jsonb_object_agg(code, COALESCE(w.amount, 0) - COALESCE(p.amount, 0)), '{}'), count(p.code) = 0
      INTO delta, first_time
      FROM posted p FULL JOIN wanted w USING (code);

    cash := COALESCE((delta->>'1000')::bigint, 0);
    delta := (delta - '1000') || jsonb_build_object(contra, COALESCE((delta->>contra)::bigint, 0) + cash);
    PERFORM "veskaPostJournal"(tenant, ref_type, ref_id, c, CASE WHEN first_time THEN document_day ELSE current_date END,
      CASE WHEN first_time THEN descr ELSE 'Change to ' || descr END, who, delta);
    PERFORM "veskaPostJournal"(tenant, ref_type, ref_id, c, CASE WHEN cash_day IS NOT NULL THEN cash_day ELSE current_date END,
      'Payment: ' || descr, who, jsonb_build_object('1000', cash, contra, -cash));
  END LOOP;
END $$;

/* Customer invoices, vendor bills (an Invoice with a vendor) and expenses. */
CREATE OR REPLACE FUNCTION "veskaLedgerRecord"(r "entityRecords") RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  d jsonb := r."data";
  status text := lower(COALESCE(d->>'status', 'draft'));
  cur text := upper(COALESCE(NULLIF(d->>'currency', ''), 'USD'));
  total bigint := COALESCE("veskaCents"(d->>'total'), "veskaCents"(d->>'amount'), 0);
  tax bigint := COALESCE("veskaCents"(d->>'tax_total'), "veskaCents"(d->>'tax'), 0);
  paid bigint := COALESCE("veskaCents"(d->>'amount_paid'), 0);
  live boolean := r."deletedAt" IS NULL;
  target jsonb := '{}';
  number text := COALESCE(d->>'number', d->>'invoiceNumber', left(r."id"::text, 8));
  cost text;
  paid_day date := CASE WHEN COALESCE(d->>'payment_date', d->>'paid_at', d->>'paidAt') IS NOT NULL
    THEN "veskaDay"(d->>'payment_date', d->>'paid_at', d->>'paidAt') END;
BEGIN
  IF r."entityType" = 'Invoice' THEN
    live := live AND status IN ('sent', 'viewed', 'open', 'overdue', 'partially_paid', 'paid');
    IF status = 'paid' AND "veskaCents"(d->>'amount_paid') IS NULL THEN paid := total; END IF;
    IF COALESCE(d->>'vendorId', d->>'supplierId') IS NOT NULL THEN
      IF live THEN target := jsonb_build_object('6900', total, '2000', paid - total, '1000', -paid); END IF;
      PERFORM "veskaSyncLedger"(r."tenantId", 'Invoice', r."id", cur, target, '2000',
        "veskaDay"(d->>'issue_date', d->>'issuedAt'), paid_day, 'Bill ' || number, r."createdBy");
    ELSE
      IF live THEN target := jsonb_build_object('1100', total - paid, '4000', tax - total, '2100', -tax, '1000', paid); END IF;
      PERFORM "veskaSyncLedger"(r."tenantId", 'Invoice', r."id", cur, target, '1100',
        "veskaDay"(d->>'issue_date', d->>'issuedAt'), paid_day, 'Invoice ' || number, r."createdBy");
    END IF;
  ELSIF r."entityType" = 'Expense' THEN
    live := live AND status IN ('approved', 'paid');
    cost := CASE lower(COALESCE(d->>'category', '')) WHEN 'travel' THEN '6100' WHEN 'meals' THEN '6200' WHEN 'equipment' THEN '6300'
      WHEN 'software' THEN '6400' WHEN 'office' THEN '6500' ELSE '6900' END;
    IF live AND status = 'paid' THEN target := jsonb_build_object(cost, total, '1000', -total);
    ELSIF live THEN target := jsonb_build_object(cost, total, '2000', -total); END IF;
    PERFORM "veskaSyncLedger"(r."tenantId", 'Expense', r."id", cur, target, '2000',
      "veskaDay"(d->>'date'), paid_day, 'Expense ' || left(COALESCE(d->>'description', number), 200), r."createdBy");
  END IF;
END $$;

CREATE OR REPLACE FUNCTION "veskaLedgerRecordChanged"() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW."data" = OLD."data" AND NEW."deletedAt" IS NOT DISTINCT FROM OLD."deletedAt" THEN RETURN NULL; END IF;
  PERFORM "veskaLedgerRecord"(NEW);
  RETURN NULL;
END $$;

DROP TRIGGER IF EXISTS "ledgerPosting" ON "entityRecords";
CREATE TRIGGER "ledgerPosting" AFTER INSERT OR UPDATE ON "entityRecords" FOR EACH ROW
  WHEN (NEW."entityType" IN ('Invoice', 'Expense')) EXECUTE FUNCTION "veskaLedgerRecordChanged"();

CREATE OR REPLACE FUNCTION "veskaLedgerPayroll"(r "payrollRuns") RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public SET timezone = 'UTC' AS $$
DECLARE
  gross bigint := round(r."totalGross" * 100)::bigint;
  net bigint := round(r."totalNet" * 100)::bigint;
  target jsonb := '{}';
BEGIN
  IF r."id" !~ '^[0-9a-f-]{36}$' OR r."tenantId" !~ '^[0-9a-f-]{36}$' THEN RETURN; END IF;
  -- Net pay is owed until it is paid. What was withheld stays owed to the authorities.
  IF r."status" = 'approved' THEN target := jsonb_build_object('6000', gross, '2200', -net, '2300', net - gross);
  ELSIF r."status" = 'paid' THEN target := jsonb_build_object('6000', gross, '1000', -net, '2300', net - gross); END IF;
  PERFORM "veskaSyncLedger"(r."tenantId"::uuid, 'PayrollRun', r."id"::uuid, upper(r."currency"), target, '2200',
    r."periodEnd", r."paidAt"::date, 'Payroll ' || r."name", NULL);
END $$;

CREATE OR REPLACE FUNCTION "veskaLedgerPayrollChanged"() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  PERFORM "veskaLedgerPayroll"(NEW);
  RETURN NULL;
END $$;

DROP TRIGGER IF EXISTS "ledgerPosting" ON "payrollRuns";
CREATE TRIGGER "ledgerPosting" AFTER INSERT OR UPDATE ON "payrollRuns" FOR EACH ROW EXECUTE FUNCTION "veskaLedgerPayrollChanged"();

-- Bring existing documents into the ledger. Running this again changes nothing.
SELECT "veskaLedgerRecord"(r) FROM "entityRecords" r WHERE r."entityType" IN ('Invoice', 'Expense');
SELECT "veskaLedgerPayroll"(r) FROM "payrollRuns" r WHERE EXISTS (SELECT 1 FROM "tenants" t WHERE t."id"::text = r."tenantId");

ALTER TABLE "ledgerAccounts" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "ledgerSettings" ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "ledgerAccountsTenantIsolation" ON "ledgerAccounts";
CREATE POLICY "ledgerAccountsTenantIsolation" ON "ledgerAccounts"
  USING ("tenantId"::text = current_setting('app.tenant_id', true)) WITH CHECK ("tenantId"::text = current_setting('app.tenant_id', true));
DROP POLICY IF EXISTS "ledgerSettingsTenantIsolation" ON "ledgerSettings";
CREATE POLICY "ledgerSettingsTenantIsolation" ON "ledgerSettings"
  USING ("tenantId"::text = current_setting('app.tenant_id', true)) WITH CHECK ("tenantId"::text = current_setting('app.tenant_id', true));

-- ── Plugins ───────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS "pluginInstalls" (
  "tenantId" uuid NOT NULL REFERENCES "tenants"("id") ON DELETE CASCADE,
  "pluginId" text NOT NULL,
  "version" text NOT NULL,
  "enabled" boolean NOT NULL DEFAULT true,
  "config" jsonb NOT NULL DEFAULT '{}',
  -- Encrypted JSON: API keys, webhook secrets and OAuth tokens.
  "secrets" text,
  "hookKey" text NOT NULL UNIQUE,
  -- "Invoice.paid", "Contact.created", ...
  "events" text[] NOT NULL DEFAULT '{}',
  -- Set for plugins that are not bundled with Veska.
  "manifest" jsonb,
  "code" text,
  "installedBy" uuid,
  "createdAt" timestamptz NOT NULL DEFAULT now(),
  "updatedAt" timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY ("tenantId", "pluginId")
);

CREATE TABLE IF NOT EXISTS "pluginEvents" (
  "id" bigserial PRIMARY KEY,
  "tenantId" uuid NOT NULL REFERENCES "tenants"("id") ON DELETE CASCADE,
  "type" text NOT NULL,
  "entityType" text NOT NULL,
  "recordId" text NOT NULL,
  "record" jsonb NOT NULL,
  "changed" text[] NOT NULL DEFAULT '{}',
  -- The plugin that made the change. It is not told about its own work.
  "source" text,
  "createdAt" timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS "pluginRuns" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "tenantId" uuid NOT NULL,
  "pluginId" text NOT NULL,
  "functionName" text NOT NULL,
  "trigger" text NOT NULL,
  "input" jsonb NOT NULL DEFAULT '{}',
  "status" text NOT NULL DEFAULT 'pending',
  "attempts" integer NOT NULL DEFAULT 0,
  "runAt" timestamptz NOT NULL DEFAULT now(),
  "error" text,
  "result" jsonb,
  "dedupeKey" text,
  "createdAt" timestamptz NOT NULL DEFAULT now(),
  "updatedAt" timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY ("tenantId", "pluginId") REFERENCES "pluginInstalls"("tenantId", "pluginId") ON DELETE CASCADE,
  UNIQUE ("tenantId", "pluginId", "dedupeKey")
);
CREATE INDEX IF NOT EXISTS "pluginRunsDueIdx" ON "pluginRuns"("runAt") WHERE "status" = 'pending';
CREATE INDEX IF NOT EXISTS "pluginRunsRecentIdx" ON "pluginRuns"("tenantId", "pluginId", "createdAt" DESC);

CREATE TABLE IF NOT EXISTS "pluginStorage" (
  "tenantId" uuid NOT NULL,
  "pluginId" text NOT NULL,
  "key" text NOT NULL,
  "value" jsonb NOT NULL,
  "updatedAt" timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY ("tenantId", "pluginId", "key"),
  FOREIGN KEY ("tenantId", "pluginId") REFERENCES "pluginInstalls"("tenantId", "pluginId") ON DELETE CASCADE
);

CREATE OR REPLACE FUNCTION "veskaPluginEvent"() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  row_new jsonb := to_jsonb(NEW);
  row_old jsonb := CASE WHEN TG_OP = 'UPDATE' THEN to_jsonb(OLD) ELSE '{}'::jsonb END;
  kind text := TG_ARGV[0];
  keys text[];
BEGIN
  IF row_new->>'deletedAt' IS NOT NULL THEN RETURN NULL; END IF;
  IF kind IS NULL THEN
    kind := row_new->>'entityType';
    row_new := COALESCE(row_new->'data', '{}'::jsonb);
    row_old := COALESCE(row_old->'data', '{}'::jsonb);
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM "pluginInstalls" p, unnest(p."events") e
    WHERE p."tenantId"::text = NEW."tenantId"::text AND p."enabled" AND e LIKE kind || '.%'
  ) THEN RETURN NULL; END IF;
  SELECT COALESCE(array_agg(n.key), '{}') INTO keys FROM jsonb_each(row_new) n
    WHERE n.key NOT IN ('id', 'createdAt', 'updatedAt') AND n.value IS DISTINCT FROM row_old->n.key;
  IF TG_OP = 'UPDATE' AND cardinality(keys) = 0 THEN RETURN NULL; END IF;
  INSERT INTO "pluginEvents" ("tenantId", "type", "entityType", "recordId", "record", "changed", "source")
    VALUES (NEW."tenantId"::text::uuid, CASE WHEN TG_OP = 'INSERT' THEN 'created' ELSE 'updated' END, kind, NEW."id"::text, row_new, keys,
      NULLIF(current_setting('veska.plugin', true), ''));
  RETURN NULL;
END $$;

DROP TRIGGER IF EXISTS "pluginEvent" ON "entityRecords";
CREATE TRIGGER "pluginEvent" AFTER INSERT OR UPDATE ON "entityRecords" FOR EACH ROW
  WHEN (NEW."entityType" IN ('Invoice', 'Expense', 'Ticket')) EXECUTE FUNCTION "veskaPluginEvent"();
DROP TRIGGER IF EXISTS "pluginEvent" ON "crmContacts";
CREATE TRIGGER "pluginEvent" AFTER INSERT OR UPDATE ON "crmContacts" FOR EACH ROW EXECUTE FUNCTION "veskaPluginEvent"('Contact');
DROP TRIGGER IF EXISTS "pluginEvent" ON "crmDeals";
CREATE TRIGGER "pluginEvent" AFTER INSERT OR UPDATE ON "crmDeals" FOR EACH ROW EXECUTE FUNCTION "veskaPluginEvent"('Deal');

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['pluginInstalls', 'pluginEvents', 'pluginRuns', 'pluginStorage'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON %I', t || 'TenantIsolation', t);
    EXECUTE format('CREATE POLICY %I ON %I USING ("tenantId"::text = current_setting(''app.tenant_id'', true)) WITH CHECK ("tenantId"::text = current_setting(''app.tenant_id'', true))', t || 'TenantIsolation', t);
  END LOOP;
END $$;
