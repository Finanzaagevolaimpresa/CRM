BEGIN;
-- CreateTable
CREATE TABLE "ContractWorkspace" (
    "id" UUID NOT NULL,
    "ownerId" TEXT NOT NULL,
    "currentDocumentId" UUID NOT NULL,
    "version" INTEGER NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "ContractWorkspace_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ContractWorkspaceRevision" (
    "documentId" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "revision" INTEGER NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ContractWorkspaceRevision_pkey" PRIMARY KEY ("documentId")
);

-- CreateTable
CREATE TABLE "ContractSigningInvitation" (
    "id" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "documentId" UUID NOT NULL,
    "actorId" TEXT NOT NULL,
    "sessionId" UUID NOT NULL,
    "requestHash" CHAR(64) NOT NULL,
    "recipient" VARCHAR(254) NOT NULL,
    "signerName" VARCHAR(160) NOT NULL,
    "tokenHash" CHAR(64) NOT NULL,
    "expiresAt" TIMESTAMPTZ(3) NOT NULL,
    "revokedAt" TIMESTAMPTZ(3),
    "otpHash" CHAR(64),
    "otpExpiresAt" TIMESTAMPTZ(3),
    "otpAttempts" INTEGER NOT NULL DEFAULT 0,
    "otpRequests" INTEGER NOT NULL DEFAULT 0,
    "otpRequestedAt" TIMESTAMPTZ(3),
    "grantHash" CHAR(64),
    "grantExpiresAt" TIMESTAMPTZ(3),
    "verifiedAt" TIMESTAMPTZ(3),
    "consumedAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ContractSigningInvitation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ContractSigningMail" (
    "id" UUID NOT NULL,
    "invitationId" UUID NOT NULL,
    "purpose" VARCHAR(20) NOT NULL,
    "outcome" VARCHAR(24) NOT NULL,
    "providerReceipt" VARCHAR(160),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "settledAt" TIMESTAMPTZ(3),

    CONSTRAINT "ContractSigningMail_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ContractSigningEvidence" (
    "id" UUID NOT NULL,
    "invitationId" UUID NOT NULL,
    "documentId" UUID NOT NULL,
    "artifactDocumentId" TEXT NOT NULL,
    "originalSha256" CHAR(64) NOT NULL,
    "artifactSha256" CHAR(64) NOT NULL,
    "evidenceSha256" CHAR(64) NOT NULL,
    "kind" VARCHAR(32) NOT NULL,
    "evidence" JSONB NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ContractSigningEvidence_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ContractWorkspace_currentDocumentId_key" ON "ContractWorkspace"("currentDocumentId");

-- CreateIndex
CREATE INDEX "ContractWorkspace_ownerId_updatedAt_idx" ON "ContractWorkspace"("ownerId", "updatedAt");

-- CreateIndex
CREATE UNIQUE INDEX "ContractWorkspaceRevision_workspaceId_revision_key" ON "ContractWorkspaceRevision"("workspaceId", "revision");

-- CreateIndex
CREATE UNIQUE INDEX "ContractSigningInvitation_tokenHash_key" ON "ContractSigningInvitation"("tokenHash");

-- CreateIndex
CREATE UNIQUE INDEX "ContractSigningInvitation_grantHash_key" ON "ContractSigningInvitation"("grantHash");

-- CreateIndex
CREATE INDEX "ContractSigningInvitation_workspaceId_createdAt_idx" ON "ContractSigningInvitation"("workspaceId", "createdAt");

-- CreateIndex
CREATE INDEX "ContractSigningMail_invitationId_purpose_idx" ON "ContractSigningMail"("invitationId", "purpose");

-- CreateIndex
CREATE UNIQUE INDEX "ContractSigningEvidence_invitationId_key" ON "ContractSigningEvidence"("invitationId");

-- CreateIndex
CREATE UNIQUE INDEX "ContractSigningEvidence_documentId_key" ON "ContractSigningEvidence"("documentId");

-- CreateIndex
CREATE UNIQUE INDEX "ContractSigningEvidence_artifactDocumentId_key" ON "ContractSigningEvidence"("artifactDocumentId");

-- AddForeignKey
ALTER TABLE "ContractWorkspaceRevision" ADD CONSTRAINT "ContractWorkspaceRevision_documentId_fkey" FOREIGN KEY ("documentId") REFERENCES "OperationalDocument"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "ContractWorkspaceRevision" ADD CONSTRAINT "ContractWorkspaceRevision_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "ContractWorkspace"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "ContractSigningInvitation" ADD CONSTRAINT "ContractSigningInvitation_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "ContractWorkspace"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "ContractSigningInvitation" ADD CONSTRAINT "ContractSigningInvitation_documentId_fkey" FOREIGN KEY ("documentId") REFERENCES "ContractWorkspaceRevision"("documentId") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "ContractSigningMail" ADD CONSTRAINT "ContractSigningMail_invitationId_fkey" FOREIGN KEY ("invitationId") REFERENCES "ContractSigningInvitation"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "ContractSigningEvidence" ADD CONSTRAINT "ContractSigningEvidence_invitationId_fkey" FOREIGN KEY ("invitationId") REFERENCES "ContractSigningInvitation"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- These references are explicit because the legacy actor/artifact tables are shared.
ALTER TABLE "ContractWorkspace" ADD CONSTRAINT contract_workspace_owner_fk FOREIGN KEY ("ownerId") REFERENCES "User"(id) ON DELETE RESTRICT;
ALTER TABLE "ContractWorkspace" ADD CONSTRAINT contract_workspace_current_fk FOREIGN KEY ("currentDocumentId") REFERENCES "OperationalDocument"(id) ON DELETE RESTRICT;
ALTER TABLE "ContractSigningInvitation" ADD CONSTRAINT contract_invitation_actor_fk FOREIGN KEY ("actorId") REFERENCES "User"(id) ON DELETE RESTRICT;
ALTER TABLE "ContractSigningInvitation" ADD CONSTRAINT contract_invitation_session_fk FOREIGN KEY ("sessionId") REFERENCES "InternalSession"(id) ON DELETE RESTRICT;
ALTER TABLE "ContractSigningEvidence" ADD CONSTRAINT contract_evidence_artifact_fk FOREIGN KEY ("artifactDocumentId") REFERENCES "Document"(id) ON DELETE RESTRICT;
ALTER TABLE "ContractWorkspace" ADD CONSTRAINT contract_workspace_version CHECK (version > 0);
ALTER TABLE "ContractWorkspaceRevision" ADD CONSTRAINT contract_revision_positive CHECK (revision > 0);
ALTER TABLE "ContractSigningInvitation" ADD CONSTRAINT contract_invitation_expiry CHECK ("expiresAt" > "createdAt");
ALTER TABLE "ContractSigningInvitation" ADD CONSTRAINT contract_identity_attempts CHECK ("otpAttempts" BETWEEN 0 AND 5 AND "otpRequests" BETWEEN 0 AND 5);
ALTER TABLE "ContractSigningMail" ADD CONSTRAINT contract_mail_purpose CHECK (purpose IN ('INVITATION','IDENTITY_CODE'));
ALTER TABLE "ContractSigningMail" ADD CONSTRAINT contract_mail_outcome CHECK (outcome IN ('PENDING','SIMULATED_ACCEPTED','UNKNOWN'));
ALTER TABLE "ContractSigningEvidence" ADD CONSTRAINT contract_signature_simulated_only CHECK (kind = 'SIMULATED_NOT_QUALIFIED');
CREATE TRIGGER contract_revision_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON "ContractWorkspaceRevision"
FOR EACH STATEMENT EXECUTE FUNCTION fai_operational_evidence_immutable();
CREATE TRIGGER contract_signature_evidence_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON "ContractSigningEvidence"
FOR EACH STATEMENT EXECUTE FUNCTION fai_operational_evidence_immutable();
CREATE FUNCTION fai_contract_invitation_identity() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP='DELETE' THEN RAISE EXCEPTION 'CONTRACT_INVITATION_PRESERVED'; END IF;
 IF ROW(NEW.id,NEW."workspaceId",NEW."documentId",NEW."actorId",NEW."sessionId",NEW."requestHash",NEW.recipient,NEW."signerName",NEW."tokenHash",NEW."expiresAt",NEW."createdAt")
 IS DISTINCT FROM ROW(OLD.id,OLD."workspaceId",OLD."documentId",OLD."actorId",OLD."sessionId",OLD."requestHash",OLD.recipient,OLD."signerName",OLD."tokenHash",OLD."expiresAt",OLD."createdAt")
 OR (OLD."revokedAt" IS NOT NULL AND NEW."revokedAt" IS DISTINCT FROM OLD."revokedAt")
 OR (OLD."consumedAt" IS NOT NULL AND NEW."consumedAt" IS DISTINCT FROM OLD."consumedAt")
 THEN RAISE EXCEPTION 'CONTRACT_INVITATION_IMMUTABLE_BINDING'; END IF;
 RETURN NEW;
END; $$;
CREATE TRIGGER contract_invitation_identity BEFORE UPDATE OR DELETE ON "ContractSigningInvitation"
FOR EACH ROW EXECUTE FUNCTION fai_contract_invitation_identity();
CREATE FUNCTION fai_contract_artifact_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE item text;
BEGIN
 IF TG_TABLE_NAME='Document' THEN item:=OLD.id; ELSE item:=OLD."documentId"; END IF;
 IF item LIKE 'contract-original-%' OR item LIKE 'contract-simulated-%' THEN
  -- Native version insertion advances only the access epoch. It cannot change bytes or metadata.
  IF TG_TABLE_NAME='Document' AND TG_OP='UPDATE'
    AND (to_jsonb(NEW)-'selectiveEpoch'-'updatedAt') = (to_jsonb(OLD)-'selectiveEpoch'-'updatedAt') THEN RETURN NEW; END IF;
  RAISE EXCEPTION 'CONTRACT_ORIGINAL_IMMUTABLE';
 END IF;
 IF TG_OP='DELETE' THEN RETURN OLD; END IF;
 RETURN NEW;
END; $$;
CREATE TRIGGER contract_original_document_immutable BEFORE UPDATE OR DELETE ON "Document"
FOR EACH ROW EXECUTE FUNCTION fai_contract_artifact_immutable();
CREATE TRIGGER contract_original_version_immutable BEFORE UPDATE OR DELETE ON "DocumentVersion"
FOR EACH ROW EXECUTE FUNCTION fai_contract_artifact_immutable();
CREATE FUNCTION fai_contract_workspace_identity() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP='DELETE' THEN RAISE EXCEPTION 'CONTRACT_WORKSPACE_PRESERVED'; END IF;
 IF ROW(NEW.id,NEW."ownerId",NEW."createdAt") IS DISTINCT FROM ROW(OLD.id,OLD."ownerId",OLD."createdAt")
 THEN RAISE EXCEPTION 'CONTRACT_WORKSPACE_IMMUTABLE_BINDING'; END IF;
 RETURN NEW;
END; $$;
CREATE TRIGGER contract_workspace_identity BEFORE UPDATE OR DELETE ON "ContractWorkspace"
FOR EACH ROW EXECUTE FUNCTION fai_contract_workspace_identity();
COMMIT;
