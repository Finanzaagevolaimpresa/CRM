import type { PrismaClient } from '@prisma/client';
import { verifiedAcquisitionEvent } from '../../../src/lib/lead-acquisition-contract';
import { isWp19RecoverySource } from '../../../src/lib/lead-event-contract';

type Row = {
  id: string | null; createdAt: Date; envelopeJson: string; recordHash: string;
  submission: string; digest: string; payload: string; receipt: string | null;
  ledgerHash: string | null; status: string; evidence: number | null;
};

// A caller supplies the original, out-of-band plan. Never infer a new set from a partial response.
export function checkJournal(plan: string, rows: Row[]) {
  if (!/^r1\.[a-f0-9]{64}$/.test(plan) || rows.length !== 24) throw new Error('WP19_JOURNAL_INCOMPLETE');
  const ids = new Set<string>(), submissions = new Set<string>(), receipts = new Set<string>();
  for (const row of rows) {
    if (!row.id || !row.receipt || ids.has(row.id) || submissions.has(row.submission) || receipts.has(row.receipt))
      throw new Error('WP19_JOURNAL_INCOMPLETE');
    const event = verifiedAcquisitionEvent({ ...row, id: row.id });
    if (!event || !isWp19RecoverySource(event.source) || event.source.submissionId !== row.submission
      || event.source.formVersion !== plan || event.idempotency.keyDigest !== row.digest
      || event.idempotency.payloadHash !== row.payload) throw new Error('WP19_JOURNAL_CONFLICT');
    const evidence = event.privacy.marketing.decision === 'NOT_COLLECTED' ? 1 : 2;
    if (row.status === 'PROCESSED' ? row.ledgerHash !== row.recordHash || row.evidence !== evidence
      : row.status !== 'AVAILABLE' || row.ledgerHash !== null || row.evidence !== null)
      throw new Error('WP19_RECONCILE_ONLY');
    ids.add(row.id);
    submissions.add(row.submission);
    receipts.add(row.receipt);
  }
  return [...ids];
}

// Strictly a read path. No queue claim or implicit retry when any receipt is absent or uncertain.
export async function readJournal(db: PrismaClient, plan: string) {
  const rows = await db.$queryRaw<Row[]>`
    SELECT a.submission,a.digest,a.payload,i.id,i."createdAt",i."envelopeJson",i."recordHash",i.state AS status,
           r.id AS receipt,p."sourceRecordHash" AS "ledgerHash",p."privacyEvidenceCount" AS evidence
    FROM "Wp19RecoveryAdmission" a
    LEFT JOIN "BusinessInboxEvent" i ON a.digest=i."keyDigest" AND a.payload=i."payloadHash"
    LEFT JOIN "SecureLeadGatewayReceipt" r ON r."inboxEventId"=i.id
    LEFT JOIN "LeadProjectionLedger" p ON p."inboxEventId"=i.id
    WHERE a."producerCode"='SYNTHETIC_WORDPRESS' AND a.plan=${plan}
      AND current_database() IN ('wp19_gate_a','wp19_return','fai_crm_test')
    ORDER BY a.submission`;
  return { ids: checkJournal(plan, rows), rows };
}
