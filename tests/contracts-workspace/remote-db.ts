import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, writeFile, readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { PrismaClient } from '@prisma/client';
import { documentFixture } from '../operational-documents/fixture';
import { assertAiOrchestratorEphemeralDatabaseIdentity } from '../db/ai-orchestrator-db-test-guard';
import { readOperationalDocument, confirmOperationalDocument } from '../../src/lib/operational-documents';
import { reviseContract } from '../../src/lib/contract-workspace';
import { readOrdinaryDocument } from '../../src/lib/ordinary-document-download';
import { canonicalSha256 as hash } from '../../src/lib/canonical-json';
import { bytesSha256 } from '../../src/lib/contract-signing-adapter';
import { localPathFromStoragePath } from '../../src/lib/storage';
import { previewContractRemote, confirmContractRemote, readContractRemote, transitionContractRemote,
  executeContractRemote, archiveContractRemote, type ContractRemoteQualification, type ContractRemoteSimulator } from '../../src/lib/contract-remote-journal';
import type { ActivationPlan, SyntheticEvent } from '../../src/lib/contract-activation-protocol';

const db = new PrismaClient();
before(async () => { await assertAiOrchestratorEphemeralDatabaseIdentity(db); });
after(async () => { await db.$disconnect(); });
async function fixture() {
  const f = await documentFixture(db), created = await f.create();
  const data = await readOperationalDocument(db, f.owner.session, created.id);
  await confirmOperationalDocument(db, f.owner.session, { commandId: randomUUID(), documentId: created.id, contentHash: data.row.contentHash, confirmed: true });
  const runtime: ContractRemoteQualification = { mode: 'SIMULATED_NOT_QUALIFIED', encryptionKey: randomBytes(32), configurationRevision: 1, providerContractHash: hash('synthetic-provider-only') };
  const input = { commandId: randomUUID(), documentId: created.id, contentHash: data.row.contentHash,
    recipients: [{ identityId: randomUUID(), email: 'signer@customer.invalid.test', order: 1 }], expiresInDays: 7, delivery: 'EMAIL' as const };
  const preview = await previewContractRemote(db, f.owner.session, input, runtime);
  const confirm = { token: preview.token, confirmationHash: preview.confirmationHash, previewConfirmed: true, recipientConfirmed: true };
  const create = () => confirmContractRemote(db, f.owner.session, confirm, runtime);
  const event = (type: 'SUBMIT' | 'RECONCILE' | 'REVOKE') => ({ id: randomUUID(), binding: preview.confirmationHash, type });
  return { ...f, created, data, runtime, input, preview, confirm, create, event };
}
function simulator(binding: string) {
  let submitCount = 0, cancelCount = 0, queryCount = 0, retrievalCount = 0;
  let lostAcknowledgment = false, signed = false, archiveFailure = false, cancelled = false;
  let plan: ActivationPlan | null = null;
  let artifact = Buffer.from('%PDF-1.4\n% SIMULATED_NOT_QUALIFIED\n'), report = Buffer.from('');
  const reference = 'synthetic:' + randomUUID();
  const base = () => ({ id: randomUUID(), binding, authenticated: true as const });
  const accepted = (): SyntheticEvent => ({ ...base(), type: 'ACCEPTED', reference });
  const adapter: ContractRemoteSimulator = { kind: 'SIMULATED_NOT_QUALIFIED',
    async perform(instruction, _key, p) {
      plan = p;
      if (instruction === 'SUBMIT_ONCE') {
        submitCount++;
        if (lostAcknowledgment) { lostAcknowledgment = false; throw new Error('SYNTHETIC_LOST_RESPONSE'); }
        return [accepted(), ...(p.delivery === 'EMAIL' ? [{ ...base(), type: 'MAIL_ACCEPTED' as const, reference: 'synthetic:mail-' + p.commandId }] : [])];
      }
      if (instruction === 'REQUEST_CANCELLATION') { cancelCount++; cancelled = true; return [{ ...base(), type: 'CANCELLED', reference }]; }
      if (instruction === 'QUERY_BY_OPERATION_KEY') {
        queryCount++;
        if (cancelled) return [{ ...base(), type: 'CANCELLED', reference }];
        if (!signed) return [accepted()];
        report = Buffer.from(JSON.stringify({ kind: 'SIMULATED_NOT_QUALIFIED', documentId: p.documentId,
          originalSha256: p.originalSha256, signerSetHash: hash(p.recipients), artifactSha256: bytesSha256(artifact) }));
        return [{ ...base(), type: 'SIGNATURE', reference, kind: 'SIMULATED_NOT_QUALIFIED', originalSha256: p.originalSha256,
          signerSetHash: hash(p.recipients), artifactSha256: bytesSha256(artifact), evidenceHash: bytesSha256(report), independentlyVerified: true }];
      }
      return [];
    },
    async retrieve() { retrievalCount++; if (archiveFailure) { archiveFailure = false; throw new Error('SYNTHETIC_ARCHIVE_UNAVAILABLE'); }
      return { artifact, validationReport: report }; },
  };
  return { adapter, accepted, reference, get plan() { return plan; }, get files() { return { artifact, validationReport: report }; },
    counts: () => ({ submitCount, cancelCount, queryCount, retrievalCount }), loseResponse: () => { lostAcknowledgment = true; },
    sign: () => { signed = true; }, failArchive: () => { archiveFailure = true; }, changeArtifact: () => { artifact = Buffer.from('changed'); } };
}

test('preview confirms assistenza sender; immutable encrypted intent and same-command replay', async () => {
  const f = await fixture();
  assert.equal(f.preview.sender.address, 'assistenza@finanzaagevolaimpresa.it');
  await assert.rejects(previewContractRemote(db, f.owner.session, { ...f.input, expiresInDays: 2 }, f.runtime));
  await assert.rejects(previewContractRemote(db, f.owner.session, { ...f.input,
    recipients: [{ ...f.input.recipients[0], email: 'recipient@example.com' }] }, f.runtime));
  await assert.rejects(confirmContractRemote(db, f.owner.session, { ...f.confirm, previewConfirmed: false }, f.runtime));
  const result = await f.create(); assert.equal(result.replay, false); assert.equal((await f.create()).replay, true);
  const rows = await db.$queryRawUnsafe<Array<{ sealedPlan: unknown }>>('SELECT "sealedPlan" FROM "ContractRemoteIntent" WHERE id=$1::uuid', result.id);
  assert.ok(!JSON.stringify(rows).includes('signer@customer.invalid.test'));
  await assert.rejects(db.$executeRawUnsafe('UPDATE "ContractRemoteIntent" SET "ownerEpoch"=99 WHERE id=$1::uuid', result.id));
  await assert.rejects(db.$executeRawUnsafe('DELETE FROM "ContractRemoteObservation" WHERE "intentId"=$1::uuid', result.id));
  assert.equal((await readContractRemote(db, f.owner.session, result.id, f.runtime)).stage, 'PREPARED');
});

test('two owners and Admin; foreign reads, confirmations, actions and original downloads denied', async () => {
  const a = await fixture(), b = await fixture(), issued = await a.create();
  for (const actor of [a.other.session, b.owner.session, a.technical.session]) {
    await assert.rejects(confirmContractRemote(db, actor, a.confirm, a.runtime));
    await assert.rejects(readContractRemote(db, actor, issued.id, a.runtime));
    await assert.rejects(transitionContractRemote(db, actor, issued.id, a.event('SUBMIT'), a.runtime));
  }
  assert.equal((await readContractRemote(db, a.admin.session, issued.id, a.runtime)).stage, 'PREPARED');
  const originalId = 'contract-remote-original-' + issued.id;
  await assert.rejects(readOrdinaryDocument(db, a.owner.session, originalId, null));
  assert.ok((await readOrdinaryDocument(db, a.admin.session, originalId, null)).bytes.length);
  await assert.rejects(db.document.update({ where: { id: originalId }, data: { checksum: '0'.repeat(64) } }));
});

test('concurrent distinct confirmations and submissions create one intent and one side effect', async () => {
  const f = await fixture();
  const previews = await Promise.all([f.preview, previewContractRemote(db, f.owner.session, { ...f.input, commandId: randomUUID() }, f.runtime)]);
  const results = await Promise.allSettled(previews.map(p => confirmContractRemote(db, f.owner.session,
    { ...f.confirm, token: p.token, confirmationHash: p.confirmationHash }, f.runtime)));
  const won = results.filter(r => r.status === 'fulfilled'); assert.equal(won.length, 1);
  const result = (won[0] as PromiseFulfilledResult<{ id: string }>).value;
  const preview = previews[result.id === f.input.commandId ? 0 : 1], p = simulator(preview.confirmationHash);
  await Promise.allSettled([1, 2, 3].map(() => executeContractRemote(db, f.owner.session, result.id,
    { id: randomUUID(), binding: preview.confirmationHash, type: 'SUBMIT' }, f.runtime, p.adapter)));
  assert.equal(p.counts().submitCount, 1);
  assert.equal((await db.$queryRawUnsafe<Array<{ count: bigint }>>('SELECT count(*) FROM "ContractRemoteDispatch" WHERE "intentId"=$1::uuid', result.id))[0].count, 1n);
});

test('lost response is reconciled on the same operation key; never blindly resubmitted', async () => {
  const f = await fixture(), issued = await f.create(), p = simulator(f.preview.confirmationHash); p.loseResponse();
  assert.equal((await executeContractRemote(db, f.owner.session, issued.id, f.event('SUBMIT'), f.runtime, p.adapter)).stage, 'UNKNOWN');
  await assert.rejects(executeContractRemote(db, f.owner.session, issued.id, f.event('SUBMIT'), f.runtime, p.adapter));
  assert.equal((await executeContractRemote(db, f.owner.session, issued.id, f.event('RECONCILE'), f.runtime, p.adapter)).stage, 'WAITING_SIGNER');
  assert.equal(p.counts().submitCount, 1); assert.equal(p.counts().queryCount, 1);
});

test('separate process crash after commit, before/after provider acceptance, survives restart without resend', async () => {
  for (const acceptedBeforeCrash of [false, true]) {
    const f = await fixture(), issued = await f.create(), folder = await mkdtemp(path.join(os.tmpdir(), 'contracts-remote-crash-'));
    const receiptPath = path.join(folder, 'provider-receipt.json'), inputPath = path.join(folder, 'private-input.json');
    await writeFile(inputPath, JSON.stringify({ actor: f.owner.session, id: issued.id, event: f.event('SUBMIT'), acceptedBeforeCrash, receiptPath,
      runtime: { ...f.runtime, encryptionKey: Buffer.from(f.runtime.encryptionKey).toString('base64') } }), { mode: 0o600 });
    const child = spawnSync(process.execPath, ['--import', 'tsx', 'tests/contracts-workspace/remote-crash.ts', inputPath], { timeout: 60_000 });
    assert.equal(child.status, 42, 'child must exit only after its durable dispatch claim');
    const reconnected = new PrismaClient();
    try {
      assert.equal((await readContractRemote(reconnected, f.owner.session, issued.id, f.runtime)).stage, 'SUBMITTING');
      let sends = 0, queries = 0;
      const adapter: ContractRemoteSimulator = { kind: 'SIMULATED_NOT_QUALIFIED', async perform(instruction, operationKey) {
        if (instruction === 'SUBMIT_ONCE') sends++;
        if (instruction !== 'QUERY_BY_OPERATION_KEY') throw new Error('RESEND_DENIED'); queries++;
        if (!acceptedBeforeCrash) return [];
        const receipt = JSON.parse(await readFile(receiptPath, 'utf8')); assert.equal(receipt.operationKey, operationKey);
        return [{ id: randomUUID(), binding: f.preview.confirmationHash, type: 'ACCEPTED', reference: 'synthetic:crash-recovered', authenticated: true }];
      } };
      const result = await executeContractRemote(reconnected, f.owner.session, issued.id, f.event('RECONCILE'), f.runtime, adapter);
      assert.equal(result.stage, acceptedBeforeCrash ? 'WAITING_SIGNER' : 'SUBMITTING'); assert.equal(sends, 0); assert.equal(queries, 1);
    } finally { await reconnected.$disconnect(); }
  }
});

test('verified synthetic artifact is archived once; archive failure retries the same bytes and Admin owns downloads', async () => {
  const f = await fixture(), issued = await f.create(), p = simulator(f.preview.confirmationHash);
  await executeContractRemote(db, f.owner.session, issued.id, f.event('SUBMIT'), f.runtime, p.adapter); p.sign(); p.failArchive();
  assert.equal((await executeContractRemote(db, f.owner.session, issued.id, f.event('RECONCILE'), f.runtime, p.adapter)).stage, 'ARCHIVE_PENDING');
  await assert.rejects(transitionContractRemote(db, f.owner.session, issued.id, { id: randomUUID(), binding: f.preview.confirmationHash,
    type: 'ARCHIVED', artifactSha256: bytesSha256(p.files.artifact), evidenceHash: bytesSha256(p.files.validationReport), originalVerified: true }, f.runtime));
  assert.equal((await executeContractRemote(db, f.owner.session, issued.id, f.event('RECONCILE'), f.runtime, p.adapter)).stage, 'ARCHIVED');
  assert.equal((await archiveContractRemote(db, f.owner.session, issued.id, p.files, f.runtime)).replay, true);
  assert.equal(p.counts().submitCount, 1); assert.equal(p.counts().retrievalCount, 2);
  const artifactId = 'contract-remote-artifact-' + issued.id;
  await assert.rejects(readOrdinaryDocument(db, f.owner.session, artifactId, null));
  assert.equal(bytesSha256((await readOrdinaryDocument(db, f.admin.session, artifactId, null)).bytes), bytesSha256(p.files.artifact));
  await assert.rejects(db.documentVersion.update({ where: { id: artifactId + '-v1' }, data: { checksum: '0'.repeat(64) } }));
  assert.equal((await db.contractSigningEvidence.count({ where: { documentId: f.created.id } })), 0);
  const reportId = 'contract-remote-verification-' + issued.id;
  await assert.rejects(readOrdinaryDocument(db, f.owner.session, reportId, null));
  assert.equal(bytesSha256((await readOrdinaryDocument(db, f.admin.session, reportId, null)).bytes), bytesSha256(p.files.validationReport));
  const storedReport = await db.document.findUniqueOrThrow({ where: { id: reportId } });
  await writeFile(localPathFromStoragePath(storedReport.storagePath), Buffer.from('{"tampered":true}'));
  await assert.rejects(archiveContractRemote(db, f.owner.session, issued.id, p.files, f.runtime));
  p.changeArtifact(); await assert.rejects(archiveContractRemote(db, f.owner.session, issued.id, p.files, f.runtime));
});

test('a revised contract closes access but still archives verified evidence for the preceding version', async () => {
  const f = await fixture(), issued = await f.create(), p = simulator(f.preview.confirmationHash);
  await executeContractRemote(db, f.owner.session, issued.id, f.event('SUBMIT'), f.runtime, p.adapter); p.sign(); p.failArchive();
  assert.equal((await executeContractRemote(db, f.owner.session, issued.id, f.event('RECONCILE'), f.runtime, p.adapter)).stage, 'ARCHIVE_PENDING');
  await reviseContract(db, f.owner.session, { commandId: randomUUID(), documentId: f.created.id, contentHash: f.data.row.contentHash,
    content: f.data.row.content + '\nRevisione durante recupero archivio.', reason: 'Prova di recupero della versione precedente' });
  const recovered = await executeContractRemote(db, f.owner.session, issued.id, f.event('RECONCILE'), f.runtime, p.adapter);
  assert.equal(recovered.stage, 'ARCHIVED'); assert.equal(recovered.localAccess, false);
  assert.equal(p.counts().submitCount, 1);
  assert.equal((await db.contractSigningEvidence.count({ where: { documentId: f.created.id } })), 0);
});

test('revocation and repeated late acceptance cannot duplicate the cancellation effect', async () => {
  const f = await fixture(), issued = await f.create(), p = simulator(f.preview.confirmationHash);
  await executeContractRemote(db, f.owner.session, issued.id, f.event('SUBMIT'), f.runtime, p.adapter);
  await executeContractRemote(db, f.owner.session, issued.id, f.event('REVOKE'), f.runtime, p.adapter);
  await executeContractRemote(db, f.owner.session, issued.id, f.event('REVOKE'), f.runtime, p.adapter);
  const late = await transitionContractRemote(db, f.owner.session, issued.id, p.accepted(), f.runtime);
  assert.equal(late.instructions.length, 0); assert.equal(p.counts().cancelCount, 1);
  assert.equal((await readContractRemote(db, f.owner.session, issued.id, f.runtime)).localAccess, false);
  await assert.rejects(db.$executeRawUnsafe('DELETE FROM "ContractRemoteDispatch" WHERE "intentId"=$1::uuid', issued.id));
});

test('revised version, disabled owner, changed key/configuration and forged preview fail closed', async () => {
  const f = await fixture(), issued = await f.create();
  await assert.rejects(confirmContractRemote(db, f.owner.session, { ...f.confirm, token: { ...f.preview.token, tag: '0'.repeat(32) } }, f.runtime));
  await assert.rejects(readContractRemote(db, f.owner.session, issued.id, { ...f.runtime, encryptionKey: randomBytes(32) }));
  await assert.rejects(transitionContractRemote(db, f.owner.session, issued.id, f.event('SUBMIT'), { ...f.runtime, configurationRevision: 2 }));
  await db.user.update({ where: { id: f.owner.user.id }, data: { active: false } });
  await assert.rejects(readContractRemote(db, f.admin.session, issued.id, f.runtime));
  await db.user.update({ where: { id: f.owner.user.id }, data: { active: true } });
  await assert.rejects(readContractRemote(db, f.admin.session, issued.id, f.runtime));
  const second = await fixture(), next = await second.create();
  await reviseContract(db, second.owner.session, { commandId: randomUUID(), documentId: second.created.id, contentHash: second.data.row.contentHash,
    content: second.data.row.content + '\nRevisione sintetica successiva.', reason: 'Correzione nella prova isolata' });
  await assert.rejects(transitionContractRemote(db, second.owner.session, next.id, second.event('SUBMIT'), second.runtime));
  assert.equal((await readContractRemote(db, second.owner.session, next.id, second.runtime)).localAccess, false);
});

test('missing test gates deny before database journal mutation or simulator invocation', async () => {
  const f = await fixture(), issued = await f.create(), p = simulator(f.preview.confirmationHash);
  const previous = process.env.CONTRACT_REMOTE_QUALIFICATION; process.env.CONTRACT_REMOTE_QUALIFICATION = '0';
  try { await assert.rejects(executeContractRemote(db, f.owner.session, issued.id, f.event('SUBMIT'), f.runtime, p.adapter)); }
  finally { process.env.CONTRACT_REMOTE_QUALIFICATION = previous; }
  assert.equal(p.counts().submitCount, 0);
  assert.equal((await readContractRemote(db, f.owner.session, issued.id, f.runtime)).stage, 'PREPARED');
});
