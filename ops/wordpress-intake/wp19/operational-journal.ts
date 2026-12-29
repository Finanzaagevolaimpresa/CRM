import type { PrismaClient } from '@prisma/client';
import { checkJournal } from './journal';

type Row = {
  id: string | null; createdAt: Date; envelopeJson: string; recordHash: string;
  submission: string; digest: string; payload: string; receipt: string | null;
  ledgerHash: string | null; status: string; evidence: number | null;
};

// Strictly a read path. No queue claim or implicit retry when any receipt is absent or uncertain.
export async function readFiniteJournal(db: PrismaClient, plan: string) {
  const rows = await db.$queryRaw<Row[]>`
    SELECT a.submission,a.digest,a.payload,i.id,i."createdAt",i."envelopeJson",i."recordHash",i.state AS status,
           r.id AS receipt,p."sourceRecordHash" AS "ledgerHash",p."privacyEvidenceCount" AS evidence
    FROM "Wp19RecoveryAdmission" a
    LEFT JOIN "BusinessInboxEvent" i ON a.digest=i."keyDigest" AND a.payload=i."payloadHash"
    LEFT JOIN "SecureLeadGatewayReceipt" r ON r."inboxEventId"=i.id
    LEFT JOIN "LeadProjectionLedger" p ON p."inboxEventId"=i.id
    WHERE current_database()='fai_crm' AND a.plan=${plan}
      AND (SELECT count(*) FROM "_prisma_migrations")=80
      AND EXISTS (SELECT FROM "_prisma_migrations"
        WHERE migration_name='20261228180000_wp19_finite_recovery' AND finished_at IS NOT NULL AND rolled_back_at IS NULL
          AND checksum='d9cdb7ee15bd6203fcf6eaaef4e0e268f5c9798df21477f4f4c2c2a3246bc2a8')
      AND (SELECT count(*) FROM "Wp19RecoveryAdmission")=24
      AND a."producerCode" = (SELECT "producerCode" FROM "SecureLeadGatewayKeyVersion"
        WHERE status='ACTIVE' AND "retiredAt" IS NULL AND "revokedAt" IS NULL AND "acceptUntil" IS NULL
          AND "acceptFrom" <= clock_timestamp())
    ORDER BY a.submission`;
  return { ids: checkJournal(plan, rows), rows };
}
