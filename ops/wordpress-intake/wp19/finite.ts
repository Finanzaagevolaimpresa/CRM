import { createHash, randomUUID } from 'node:crypto';
import type { PrismaClient } from '@prisma/client';
import { networkInterfaces } from 'node:os';
import { readFiniteJournal } from './operational-journal';
import { createPrismaLeadIntakeConsumerOperations, runLeadIntakeConsumer } from '../../../src/lib/lead-intake-consumer';
import { projectClaimedLeadInboxEvent } from '../../../src/lib/lead-projection';
import {
  assertLeadIdentityKeyConsensus, digestLeadIdentitySignals, discoverLeadIdentityCandidates,
  normalizeLeadIdentitySignals, readLeadIdentityKeyFile,
} from '../../../src/lib/lead-identity';

const origin = 'https://richieste.finanzaagevolaimpresa.it';
const planPin = 'r1.09628107489a61deaaace15799ebcc7a5d8830b83cfaf65ea5a16d95b5125cb8';
const hash = (lines: string[]) => createHash('sha256').update(lines.join('\n')).digest('hex');
const hex = /^[a-f0-9]{64}$/;
export type FrozenRow = Readonly<{
  submission: string; plan: string; digest: string; payload: string; version: string;
  decision: 'ADMIT' | 'QUARANTINE';
}>;
function check(condition: unknown): asserts condition {
  if (!condition) throw new Error('WP19_FINITE_DENIED');
}

// One ordered authority. A digest over just the IDs would allow a swap of identity decisions.
export function checkScope(input: readonly FrozenRow[], site: string) {
  check(input.length === 24 && input.filter(r => r.decision === 'QUARANTINE').length === 1);
  const production = site === origin;
  check(production || (site === 'https://wp19.synthetic.invalid' && process.env.WP19_LOOPBACK_80 === '1'
    && Object.keys(networkInterfaces()).join(',') === 'lo'));
  const keys: string[] = [], lines: string[] = [];
  let last = 0;
  for (const r of input) {
    check(/^WPFORM:19:ENTRY:[1-9][0-9]*$/.test(r.submission));
    const id = Number(r.submission.split(':')[3]);
    check(Number.isSafeInteger(id) && id > last && r.plan === input[0].plan
      && ['ADMIT','QUARANTINE'].includes(r.decision) && [r.digest,r.payload,r.version].every(s => hex.test(s)));
    last = id;
    const key = site + '|' + r.submission;
    keys.push(key);
    lines.push([key, r.decision, r.version].join('|'));
  }
  check(new Set(input.map(r=>r.digest)).size === 24 && new Set(input.map(r=>r.payload)).size === 24);
  check(input[0].plan === 'r1.' + hash(lines));
  if (production) check(input[0].plan === planPin &&
    hash(keys) === '4e6fccacafc95a87b2d9cbfb0bd1aa75c41308a4a1cbd72bd07f682b68749018');
  return input[0].plan;
}

// No queue scan. Reconcile all admissions and recheck identity before the one selected claim.
// The projection repeats the decision inside the identity lock, before any Lead is created.
export async function projectOne(db: PrismaClient, site: string, input: readonly FrozenRow[],
  submission: string, keyFilePath: string) {
  const batch = input.map(r => Object.freeze({ ...r }));
  const plan = checkScope(batch, site);
  const { rows } = await readFiniteJournal(db, plan);
  for (const row of rows) {
    const frozen = batch.find(b => b.submission === row.submission);
    check(frozen && frozen.digest === row.digest && frozen.payload === row.payload);
  }
  const row = rows.find(r => r.submission === submission);
  const frozen = batch.find(b => b.submission === submission);
  check(row?.id && row.receipt && frozen && row.status === 'AVAILABLE');
  const id = row.id;
  const state = await db.businessInboxEvent.findUniqueOrThrow({ where: { id },
    select: { state: true, attemptCount: true, recordHash: true } });
  check(state.attemptCount === 0 && state.state === 'AVAILABLE' && state.recordHash === row.recordHash);
  const event = JSON.parse(row.envelopeJson);
  check(event.privacy.marketing.decision === 'NOT_COLLECTED');
  const key = await readLeadIdentityKeyFile(keyFilePath);
  const candidates = await db.$transaction(async tx => {
    const active = await assertLeadIdentityKeyConsensus(tx, key);
    return discoverLeadIdentityCandidates(tx, { identityKeyVersionId: active.id,
      signals: digestLeadIdentitySignals(key, normalizeLeadIdentitySignals(event.payload)) });
  });
  const held = frozen.decision === 'QUARANTINE';
  check(held === (candidates.length > 0));
  const operations = createPrismaLeadIntakeConsumerOperations(db);
  const result = await runLeadIntakeConsumer({
    ...operations,
    async recover(n, ids) {
      check(n === 1 && ids?.length === 1 && ids[0] === id);
      return operations.recover(n, ids);
    },
    async claim(owner, ids) {
      check(ids?.length === 1 && ids[0] === id);
      return operations.claim(owner, ids);
    },
    async project(lease) {
      check(lease.eventRowId === id);
      return projectClaimedLeadInboxEvent(db, lease, { keyFilePath,
        finiteRecovery: { plan, inboxId: id, submission, recordHash: row.recordHash, decision: frozen.decision } });
    },
  }, {
    environment: { VNX01_LEAD_INTAKE_CONSUMER_ENABLED: '1', VNX01_LEAD_INTAKE_LEASE_OWNER_ID: randomUUID(),
      VNX01_LEAD_INTAKE_BATCH_SIZE: '1', VNX01_LEAD_INTAKE_RECOVERY_BATCH_SIZE: '1',
      VNX05_LEAD_INTAKE_PILOT_ENABLED: '1', VNX05_LEAD_INTAKE_INBOX_EVENT_IDS: JSON.stringify([id]),
      LEAD_IDENTITY_KEY_FILE: keyFilePath, WEBSITE_LEAD_MODE: 'disabled' },
    logger: () => {},
  });
  check(result.claimed === 1 && !result.failed && !result.deadLettered && !result.retried && !result.recovered
    && result.projectedNew === Number(!held) && result.reviewRequired === Number(held));
  const ledger = await db.leadProjectionLedger.findUniqueOrThrow({ where: { inboxEventId: id },
    select: { state: true, leadId: true, privacyEvidenceCount: true, sourceRecordHash: true } });
  check(ledger.state === (held ? 'REVIEW_REQUIRED' : 'PROJECTED_NEW') && !!ledger.leadId === !held
    && ledger.privacyEvidenceCount === 1 && ledger.sourceRecordHash === row.recordHash);
  return ledger.state;
}
