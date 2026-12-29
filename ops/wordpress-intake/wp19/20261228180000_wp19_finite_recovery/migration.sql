-- Operational migration. The controller verifies the raw bytes, opens the sole transaction,
-- sets transaction-local pins and compares the catalog before recording the ledger and COMMIT.
-- Standalone execution (including an unqualified Prisma invocation) must fail closed.
SET LOCAL search_path = pg_catalog, public;
SET LOCAL lock_timeout = '4s';
SET LOCAL statement_timeout = '25s';

DO $scope$
DECLARE
  prefix text;
  issuer text;
  instance text;
BEGIN
  IF current_database() <> 'fai_crm' OR pg_is_in_recovery()
     OR current_setting('transaction_isolation') <> 'serializable'
     OR current_setting('wp19.attempt', true) IS NULL
     OR current_setting('wp19.attempt') !~ '^[0-9a-f]{64}$'
     OR current_setting('wp19.stage', true) IS DISTINCT FROM 'BEFORE_RELEASE'
     OR current_setting('wp19.migration', true) IS DISTINCT FROM '20261228180000_wp19_finite_recovery' THEN
    RAISE EXCEPTION 'WP19_TARGET';
  END IF;
  SELECT encode(sha256(convert_to(system_identifier::text, 'UTF8')), 'hex')
    INTO STRICT instance FROM pg_control_system();
  IF instance IS DISTINCT FROM current_setting('wp19.cluster', true)
     OR (SELECT oid::text FROM pg_database WHERE datname=current_database())
           IS DISTINCT FROM current_setting('wp19.database_oid', true) THEN
    RAISE EXCEPTION 'WP19_INSTANCE';
  END IF;

  LOCK TABLE public."_prisma_migrations", public."SecureLeadGatewayKeyVersion",
    public."LeadProjectionLedger", public."BusinessInboxEvent",
    public."BusinessOutboxEvent", public."WorkflowEnrollment" IN SHARE ROW EXCLUSIVE MODE;
  SELECT encode(sha256(convert_to('{' || string_agg(to_json(migration_name)::text || ':' ||
    to_json(checksum)::text, ',' ORDER BY migration_name COLLATE "C") || '}', 'UTF8')), 'hex')
    INTO prefix FROM public."_prisma_migrations"
    WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL;
  IF prefix IS DISTINCT FROM '40681b682a262d8b8248cab49646899cb8a048b7dd0c07935d86037e26f00d89'
     OR (SELECT count(*) FROM public."_prisma_migrations") <> 79
     OR EXISTS (SELECT FROM pg_class WHERE relnamespace='public'::regnamespace AND relname ILIKE '%wp19%')
     OR EXISTS (SELECT FROM pg_proc WHERE pronamespace='public'::regnamespace AND proname LIKE 'wp19%')
     OR EXISTS (SELECT FROM pg_trigger WHERE NOT tgisinternal AND tgname LIKE 'wp19%')
     OR EXISTS (SELECT FROM public."BusinessInboxEvent"
       WHERE "envelopeJson"::jsonb #>> '{source,formCode}' = 'WP19RECOVERY') THEN
    RAISE EXCEPTION 'WP19_PREFIX_OR_PARTIAL';
  END IF;
  SELECT "producerCode" INTO STRICT issuer FROM public."SecureLeadGatewayKeyVersion"
    WHERE status='ACTIVE' AND "acceptFrom" <= clock_timestamp() AND "acceptUntil" IS NULL
      AND "retiredAt" IS NULL AND "revokedAt" IS NULL;
  IF encode(sha256(convert_to(issuer,'UTF8')),'hex') IS DISTINCT FROM current_setting('wp19.issuer',true) THEN
    RAISE EXCEPTION 'WP19_PRODUCER';
  END IF;
END $scope$;

SET LOCAL search_path = public, pg_catalog;
-- The plan digest includes origin, form, entry, individual admission and source fingerprint.
-- The unique producer/submission binding survives a restart and prevents admission under a second plan.
DO $table$
DECLARE
  issuer text;
BEGIN
  SELECT "producerCode" INTO STRICT issuer FROM "SecureLeadGatewayKeyVersion"
    WHERE status='ACTIVE' AND "acceptFrom" <= clock_timestamp() AND "acceptUntil" IS NULL
      AND "retiredAt" IS NULL AND "revokedAt" IS NULL;
  EXECUTE format($definition$
CREATE TABLE "Wp19RecoveryAdmission" (
  "producerCode" text NOT NULL CHECK ("producerCode" = %L),
  "submission" text NOT NULL CHECK ("submission" ~ '^WPFORM:19:ENTRY:[1-9][0-9]*$'),
  "plan" text NOT NULL CHECK ("plan" ~ '^r1[.][0-9a-f]{64}$'),
  "digest" text NOT NULL UNIQUE CHECK ("digest" ~ '^[0-9a-f]{64}$'),
  "payload" text NOT NULL UNIQUE CHECK ("payload" ~ '^[0-9a-f]{64}$'),
  PRIMARY KEY ("producerCode","submission")
)$definition$, issuer);
END $table$;

CREATE FUNCTION wp19_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'WP19_IMMUTABLE_ADMISSION';
END $$;
CREATE TRIGGER wp19_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON "Wp19RecoveryAdmission"
  FOR EACH STATEMENT EXECUTE FUNCTION wp19_immutable();

CREATE FUNCTION wp19_guard_source() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  body jsonb := NEW."envelopeJson"::jsonb;
BEGIN
  IF body #>> '{source,formCode}' = 'WP19RECOVERY' THEN
    IF body #>> '{source,systemCode}' IS DISTINCT FROM 'WORDPRESS'
       OR NOT EXISTS (SELECT FROM "Wp19RecoveryAdmission" a
           WHERE a."plan" = body #>> '{source,formVersion}' AND a."submission" = body #>> '{source,submissionId}'
           AND a."digest" = NEW."keyDigest" AND a."payload" = NEW."payloadHash")
       OR (SELECT count(*) FROM "Wp19RecoveryAdmission" a WHERE a."plan" = body #>> '{source,formVersion}') <> 24 THEN
      RAISE EXCEPTION 'WP19_SOURCE_NOT_ADMITTED';
    END IF;
  ELSIF body #>> '{privacy,marketing,decision}' = 'NOT_COLLECTED' THEN
    RAISE EXCEPTION 'WP19_ABSENCE_SCOPE';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER wp19_guard_source BEFORE INSERT ON "BusinessInboxEvent"
  FOR EACH ROW EXECUTE FUNCTION wp19_guard_source();

-- Schema 79 required two receipts even when only one could truthfully exist.
ALTER TABLE "LeadProjectionLedger" DROP CONSTRAINT "LeadProjectionLedger_contract_check",
  ADD CONSTRAINT "LeadProjectionLedger_contract_check" CHECK (
    "id"::TEXT ~ '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
    AND "sourceRecordHash" ~ '^[0-9a-f]{64}$'
    AND "resultHash" ~ '^[0-9a-f]{64}$'
    AND "normalizationVersion" = 'n13-v1'
    AND "candidateCount" >= 0
    AND "version" > 0
    AND "privacyEvidenceCount" IN (1, 2)
    AND "retentionClass" = 'LEAD_PROJECTION'
    AND "retentionPolicyVersion" = 'N21_UNASSIGNED'
    AND "retentionEligibleAt" IS NULL
    AND "completedAt" IS NOT NULL
    AND "updatedAt" >= "createdAt"
    AND (
      ("state" = 'PROJECTED_NEW' AND "leadId" IS NOT NULL AND "candidateCount" = 0)
      OR ("state" = 'REVIEW_REQUIRED' AND "leadId" IS NULL)
      OR ("state" = 'RESOLVED_EXISTING' AND "leadId" IS NOT NULL AND "candidateCount" >= 1)
      OR ("state" = 'RESOLVED_NEW' AND "leadId" IS NOT NULL AND "candidateCount" >= 0)
    )
  );

CREATE FUNCTION wp19_evidence_count() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  body jsonb;
  missing boolean;
BEGIN
  SELECT "envelopeJson"::jsonb INTO STRICT body FROM "BusinessInboxEvent" WHERE id=NEW."inboxEventId";
  missing := body #>> '{source,formCode}' = 'WP19RECOVERY'
         AND body #> '{privacy,marketing}' = '{"decision":"NOT_COLLECTED"}'::jsonb;
  IF NEW."privacyEvidenceCount" <> (CASE WHEN missing THEN 1 ELSE 2 END)
     OR (missing AND (SELECT count(*) FROM "PrivacyEvidenceReceipt"
         WHERE "businessInboxEventId"=NEW."inboxEventId" AND "purposeCode"='SERVICE_REQUEST_FOLLOW_UP'
           AND "decision"='ACKNOWLEDGED') <> 1)
     OR (missing AND EXISTS (SELECT FROM "PrivacyEvidenceReceipt"
          WHERE "businessInboxEventId"=NEW."inboxEventId" AND "purposeCode"<>'SERVICE_REQUEST_FOLLOW_UP')) THEN
    RAISE EXCEPTION 'WP19_INVALID_EVIDENCE_COUNT';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER wp19_evidence_count BEFORE INSERT OR UPDATE ON "LeadProjectionLedger"
  FOR EACH ROW EXECUTE FUNCTION wp19_evidence_count();

CREATE FUNCTION wp19_suppress() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  parent uuid;
BEGIN
  IF TG_TABLE_NAME = 'WorkflowEnrollment' THEN
    IF NEW."sourceReceiptId" IS NULL THEN RETURN NEW; END IF;
    SELECT "inboxEventId" INTO STRICT parent FROM "SecureLeadGatewayReceipt" WHERE id=NEW."sourceReceiptId";
  ELSE
    parent := NEW."sourceInboxEventId";
  END IF;
  IF EXISTS (SELECT FROM "BusinessInboxEvent" i WHERE i.id=parent
      AND i."envelopeJson"::jsonb #>> '{source,formCode}'='WP19RECOVERY') THEN
    RAISE EXCEPTION 'WP19_COMMUNICATION_SUPPRESSED';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER wp19_suppress BEFORE INSERT OR UPDATE ON "WorkflowEnrollment"
  FOR EACH ROW EXECUTE FUNCTION wp19_suppress();
CREATE TRIGGER wp19_suppress BEFORE INSERT OR UPDATE ON "BusinessOutboxEvent"
  FOR EACH ROW EXECUTE FUNCTION wp19_suppress();
