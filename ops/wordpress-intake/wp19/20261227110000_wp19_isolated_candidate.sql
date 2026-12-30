-- Uninstalled candidate. The only permitted target is the empty Gate A fixture after schema 79.
BEGIN;
DO $$
BEGIN
  IF current_database() <> 'wp19_gate_a'
     OR (SELECT count(*) FROM "_prisma_migrations" WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL) <> 79
     OR EXISTS (SELECT FROM "BusinessInboxEvent") OR EXISTS (SELECT FROM "Lead")
     OR EXISTS (SELECT FROM "InternalSession") OR EXISTS (SELECT FROM "WorkflowEnrollment") THEN
    RAISE EXCEPTION 'WP19_EMPTY_FIXTURE_REQUIRED';
  END IF;
END $$;

-- The plan digest includes origin, form, entry, individual admission and source fingerprint.
-- The unique producer/submission binding survives a restart and prevents admission under a second plan.
CREATE TABLE "Wp19RecoveryAdmission" (
  "producerCode" text NOT NULL CHECK ("producerCode" = 'SYNTHETIC_WORDPRESS'),
  "submission" text NOT NULL CHECK ("submission" ~ '^WPFORM:19:ENTRY:[1-9][0-9]*$'),
  "plan" text NOT NULL CHECK ("plan" ~ '^r1[.][0-9a-f]{64}$'),
  "digest" text NOT NULL UNIQUE CHECK ("digest" ~ '^[0-9a-f]{64}$'),
  "payload" text NOT NULL UNIQUE CHECK ("payload" ~ '^[0-9a-f]{64}$'),
  PRIMARY KEY ("producerCode","submission")
);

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
COMMIT;
