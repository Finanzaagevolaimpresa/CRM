-- PROPOSAL ONLY: FAI-CRM-CONTRATTI-INVIO-FIRMA-20261204-R01, phase A.
-- Not in prisma/migrations. Executable ONLY in the explicitly isolated test DB.
-- Production schema80 remains a separate, unapproved migration candidate.
-- One additive schema80 proposal; requires a dedicated execution mandate,
-- completed provider qualification, implementation, isolated SQL/return tests.
-- Existing simulation-only tables/constraints and historical evidence remain.
BEGIN;
SET LOCAL lock_timeout = '5s';
DO $$ BEGIN
  IF current_database() <> 'fai_crm_test' OR
    (SELECT shobj_description(oid, 'pg_database') FROM pg_database WHERE datname=current_database())
      IS DISTINCT FROM 'FAI_CRM_EPHEMERAL_TEST_ONLY_V1'
    THEN RAISE EXCEPTION 'CONTRACT_REMOTE_PRODUCTION_APPLICATION_DENIED'; END IF;
  IF (SELECT count(*) FROM "_prisma_migrations" WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL) <> 79
    OR EXISTS (SELECT 1 FROM "_prisma_migrations" WHERE finished_at IS NULL AND rolled_back_at IS NULL)
    THEN RAISE EXCEPTION 'CONTRACT_REMOTE_PROPOSAL_SCHEMA79_REQUIRED'; END IF;
END $$;

CREATE TABLE "ContractRemoteIntent" (
  id UUID PRIMARY KEY,
  "workspaceId" UUID NOT NULL REFERENCES "ContractWorkspace"(id) ON DELETE RESTRICT,
  "documentId" UUID NOT NULL REFERENCES "ContractWorkspaceRevision"("documentId") ON DELETE RESTRICT,
  "ownerId" TEXT NOT NULL REFERENCES "User"(id) ON DELETE RESTRICT,
  "ownerEpoch" INTEGER NOT NULL CHECK ("ownerEpoch">0),
  "actorId" TEXT NOT NULL REFERENCES "User"(id) ON DELETE RESTRICT,
  "sessionId" UUID NOT NULL REFERENCES "InternalSession"(id) ON DELETE RESTRICT,
  "operationKind" TEXT NOT NULL CHECK ("operationKind" IN ('INVITATION_MAIL','IDENTITY_MAIL','REMOTE_SIGNATURE','REMOTE_CANCEL')),
  "operationKey" CHAR(64) NOT NULL UNIQUE CHECK ("operationKey" ~ '^[a-f0-9]{64}$'),
  "confirmationHash" CHAR(64) NOT NULL CHECK ("confirmationHash" ~ '^[a-f0-9]{64}$'),
  "originalSha256" CHAR(64) NOT NULL CHECK ("originalSha256" ~ '^[a-f0-9]{64}$'),
  "signerSetHash" CHAR(64) NOT NULL CHECK ("signerSetHash" ~ '^[a-f0-9]{64}$'),
  "providerContractHash" CHAR(64) NOT NULL CHECK ("providerContractHash" ~ '^[a-f0-9]{64}$'),
  "sealedPlan" JSONB NOT NULL CHECK (jsonb_typeof("sealedPlan")='object'),
  "originalDocumentId" TEXT NOT NULL UNIQUE REFERENCES "Document"(id) ON DELETE RESTRICT,
  "expiresAt" TIMESTAMPTZ(3) NOT NULL,
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT clock_timestamp(),
  CHECK ("expiresAt">"createdAt")
);
-- The adapter must reconstruct the exact approved payload from an immutable
-- version and a sealed configuration snapshot, never from mutable settings.
-- AES-GCM plan/state snapshots are bound to intent/revision. The qualification
-- key is generated in tests only; no production credential loader is provided.
CREATE TABLE "ContractRemoteObservation" (
  id UUID PRIMARY KEY,
  "intentId" UUID NOT NULL REFERENCES "ContractRemoteIntent"(id) ON DELETE RESTRICT,
  revision INTEGER NOT NULL CHECK (revision>0),
  "externalEventHash" CHAR(64) NOT NULL CHECK ("externalEventHash" ~ '^[a-f0-9]{64}$'),
  "eventHash" CHAR(64) NOT NULL CHECK ("eventHash" ~ '^[a-f0-9]{64}$'),
  "previousHash" CHAR(64) NOT NULL CHECK ("previousHash" ~ '^[a-f0-9]{64}$'),
  "observationHash" CHAR(64) NOT NULL CHECK ("observationHash" ~ '^[a-f0-9]{64}$'),
  "stateHash" CHAR(64) NOT NULL CHECK ("stateHash" ~ '^[a-f0-9]{64}$'),
  "sealedState" JSONB NOT NULL CHECK (jsonb_typeof("sealedState")='object'),
  "authenticationEvidenceHash" CHAR(64) CHECK ("authenticationEvidenceHash" ~ '^[a-f0-9]{64}$'),
  outcome TEXT NOT NULL CHECK (outcome IN ('PREPARED','SUBMITTING','UNKNOWN','WAITING_SIGNER',
    'ARCHIVE_PENDING','ARCHIVED','REVOKED','REVIEW_REQUIRED')),
  "remoteReferenceHash" CHAR(64) CHECK ("remoteReferenceHash" ~ '^[a-f0-9]{64}$'),
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT clock_timestamp(),
  UNIQUE ("intentId", revision), UNIQUE ("intentId", "externalEventHash")
);
CREATE TABLE "ContractRemoteDispatch" (
  "intentId" UUID NOT NULL REFERENCES "ContractRemoteIntent"(id) ON DELETE RESTRICT,
  kind TEXT NOT NULL CHECK (kind IN ('SUBMIT_ONCE','REQUEST_CANCELLATION')),
  "operationKey" CHAR(64) NOT NULL UNIQUE CHECK ("operationKey" ~ '^[a-f0-9]{64}$'),
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY ("intentId",kind)
);
CREATE TABLE "ContractRemoteArtifactEvidence" (
  kind TEXT NOT NULL DEFAULT 'SIMULATED_NOT_QUALIFIED' CHECK (kind='SIMULATED_NOT_QUALIFIED'),
  "intentId" UUID PRIMARY KEY REFERENCES "ContractRemoteIntent"(id) ON DELETE RESTRICT,
  "documentId" UUID NOT NULL REFERENCES "ContractWorkspaceRevision"("documentId") ON DELETE RESTRICT,
  "artifactDocumentId" TEXT NOT NULL UNIQUE REFERENCES "Document"(id) ON DELETE RESTRICT,
  "validationReportDocumentId" TEXT NOT NULL REFERENCES "Document"(id) ON DELETE RESTRICT,
  "originalSha256" CHAR(64) NOT NULL CHECK ("originalSha256" ~ '^[a-f0-9]{64}$'),
  "artifactSha256" CHAR(64) NOT NULL CHECK ("artifactSha256" ~ '^[a-f0-9]{64}$'),
  "validationReportHash" CHAR(64) NOT NULL CHECK ("validationReportHash" ~ '^[a-f0-9]{64}$'),
  "signerSetEvidenceHash" CHAR(64) NOT NULL CHECK ("signerSetEvidenceHash" ~ '^[a-f0-9]{64}$'),
  "trustStatusEvidenceHash" CHAR(64) NOT NULL CHECK ("trustStatusEvidenceHash" ~ '^[a-f0-9]{64}$'),
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT clock_timestamp()
);
-- Rows are evidence, not proof by themselves of a qualified signature.
-- A dedicated validated adapter and archival admission must check originals,
-- all signers/powers, certificates/trust, timestamps and current version.
CREATE FUNCTION fai_contract_remote_history_retained() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'CONTRACT_REMOTE_HISTORY_RETAINED'; END $$;
CREATE TRIGGER contract_remote_intent_retained BEFORE UPDATE OR DELETE OR TRUNCATE ON "ContractRemoteIntent"
  FOR EACH STATEMENT EXECUTE FUNCTION fai_contract_remote_history_retained();
CREATE TRIGGER contract_remote_observation_retained BEFORE UPDATE OR DELETE OR TRUNCATE ON "ContractRemoteObservation"
  FOR EACH STATEMENT EXECUTE FUNCTION fai_contract_remote_history_retained();
CREATE TRIGGER contract_remote_dispatch_retained BEFORE UPDATE OR DELETE OR TRUNCATE ON "ContractRemoteDispatch"
  FOR EACH STATEMENT EXECUTE FUNCTION fai_contract_remote_history_retained();
CREATE TRIGGER contract_remote_artifact_retained BEFORE UPDATE OR DELETE OR TRUNCATE ON "ContractRemoteArtifactEvidence"
  FOR EACH STATEMENT EXECUTE FUNCTION fai_contract_remote_history_retained();
CREATE FUNCTION fai_contract_remote_original_retained() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE document_id TEXT;
BEGIN
  IF TG_TABLE_NAME='DocumentVersion' THEN document_id := OLD."documentId"; ELSE document_id := OLD.id; END IF;
  IF EXISTS (SELECT 1 FROM "ContractRemoteIntent" WHERE "originalDocumentId"=document_id)
    OR EXISTS (SELECT 1 FROM "ContractRemoteArtifactEvidence" WHERE "artifactDocumentId"=document_id OR "validationReportDocumentId"=document_id)
    THEN RAISE EXCEPTION 'CONTRACT_REMOTE_ORIGINAL_RETAINED'; END IF;
  IF TG_OP='DELETE' THEN RETURN OLD; ELSE RETURN NEW; END IF;
END $$;
CREATE TRIGGER contract_remote_document_retained BEFORE UPDATE OR DELETE ON "Document"
  FOR EACH ROW EXECUTE FUNCTION fai_contract_remote_original_retained();
CREATE TRIGGER contract_remote_version_retained BEFORE UPDATE OR DELETE ON "DocumentVersion"
  FOR EACH ROW EXECUTE FUNCTION fai_contract_remote_original_retained();
COMMIT;
