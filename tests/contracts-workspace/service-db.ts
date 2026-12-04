import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { documentFixture } from '../operational-documents/fixture';
import { assertAiOrchestratorEphemeralDatabaseIdentity } from '../db/ai-orchestrator-db-test-guard';
import { confirmOperationalDocument, readOperationalDocument, readOperationalPdfSource, listOwnedOperationalContracts } from '../../src/lib/operational-documents';
import { readContractWorkspace, reviseContract, inviteContractSigner, requestContractIdentityCode, verifyContractIdentity,
  readInvitedContract, signInvitedContract, revokeContractInvitation, reconcileContractMail } from '../../src/lib/contract-workspace';
import { bytesSha256, simulatedSignature, type ContractMail, type ContractSigningRuntime } from '../../src/lib/contract-signing-adapter';
import { readOrdinaryDocument } from '../../src/lib/ordinary-document-download';
import { syntheticPerson } from '../selective-sharing/fixtures';
import { canReadContractAttachment } from '../../src/lib/contract-file-access';

const db = new PrismaClient();
before(async () => { await assertAiOrchestratorEphemeralDatabaseIdentity(db); });
after(async () => { await db.$disconnect(); });
function provider() {
  const mails: ContractMail[] = [], receipts = new Map<string, { outcome: 'SIMULATED_ACCEPTED'; receipt: string }>();
  let uncertain = false;
  const runtime: ContractSigningRuntime = { adapter: {
    async sendMail(mail) {
      if (!receipts.has(mail.id)) mails.push(mail);
      const receipt = { outcome: 'SIMULATED_ACCEPTED' as const, receipt: 'simulated:' + mail.id };
      receipts.set(mail.id, receipt);
      if (uncertain) { uncertain = false; throw new Error('simulated lost acknowledgement'); }
      return receipt;
    },
    async reconcileMail(id) { return receipts.get(id) ?? null; },
    async sign(request) { return simulatedSignature(request); },
  } };
  return { runtime, mails, loseAcknowledgement: () => { uncertain = true; } };
}
async function fixture() {
  const f = await documentFixture(db);
  const created = await f.create(), data = await readOperationalDocument(db, f.owner.session, created.id);
  const confirm = async (id = created.id) => {
    const row = await readOperationalDocument(db, f.owner.session, id);
    await confirmOperationalDocument(db, f.owner.session, { commandId: randomUUID(), documentId: id, contentHash: row.row.contentHash, confirmed: true });
    return row;
  };
  const invite = (extra = {}) => ({ commandId: randomUUID(), documentId: created.id, contentHash: data.row.contentHash,
    recipient: 'signer@customer.invalid.test', signerName: 'Firmatario Sintetico', expiresInDays: 7, delivery: 'EMAIL' as const,
    previewConfirmed: true as const, recipientConfirmed: true as const, ...extra });
  return { ...f, created, data, confirm, invite };
}
async function verify(token: string, p: ReturnType<typeof provider>) {
  await requestContractIdentityCode(db, { token, email: 'signer@customer.invalid.test' }, p.runtime);
  const code = p.mails.at(-1)!.text.match(/\b[0-9]{8}\b/)![0];
  return verifyContractIdentity(db, { token, code });
}

test('two independent owners, admin all; no cross-list, read, edit, invite or PDF exports', async () => {
  const a = await fixture(), b = await fixture(), p = provider();
  assert.ok((await listOwnedOperationalContracts(db, a.owner.session)).some(row => row.id === a.created.id));
  assert.ok(!(await listOwnedOperationalContracts(db, a.owner.session)).some(row => row.id === b.created.id));
  assert.ok((await listOwnedOperationalContracts(db, a.admin.session)).some(row => row.id === b.created.id));
  for (const actor of [a.other.session, b.owner.session, a.technical.session]) {
    await assert.rejects(readOperationalDocument(db, actor, a.created.id));
    await assert.rejects(reviseContract(db, actor, { commandId: randomUUID(), documentId: a.created.id, contentHash: a.data.row.contentHash, content: 'Testo estraneo non ammesso', reason: 'Tentativo sintetico' }));
    await assert.rejects(inviteContractSigner(db, actor, a.invite(), p.runtime));
  }
  await assert.rejects(readOperationalPdfSource(db, a.owner.session, a.created.id));
  assert.equal((await readOperationalPdfSource(db, a.admin.session, a.created.id)).row.id, a.created.id);
  for (const role of ['direzione', 'revisore', 'backoffice', 'amministrazione', 'collaboratore_limitato'] as const) {
    const person = await syntheticPerson(db, 'Ruolo sintetico contratti ' + role, role);
    await assert.rejects(readContractWorkspace(db, person.session, a.created.id));
    await assert.rejects(inviteContractSigner(db, person.session, a.invite(), p.runtime));
    await assert.rejects(readOperationalPdfSource(db, person.session, a.created.id));
  }
  assert.equal(p.mails.length, 0);
});

test('unsupported invitation expiration is denied before persistence or test mail dispatch', async () => {
  const f = await fixture(), p = provider(); await f.confirm();
  const before = await db.contractSigningInvitation.count();
  for (const expiresInDays of [2, 8, 29])
    await assert.rejects(inviteContractSigner(db, f.owner.session, f.invite({ expiresInDays }), p.runtime));
  assert.equal(await db.contractSigningInvitation.count(), before);
  assert.equal(p.mails.length, 0);
});

test('preview, test email, verified recipient, simulated signature, archive, single consumption and immutable original', async () => {
  const f = await fixture(), p = provider(), command = f.invite();
  await assert.rejects(inviteContractSigner(db, f.owner.session, command, p.runtime));
  await f.confirm();
  const issued = await inviteContractSigner(db, f.owner.session, command, p.runtime);
  assert.equal(issued.delivery, 'SIMULATED_ACCEPTED'); assert.equal(p.mails.length, 1);
  assert.equal((await inviteContractSigner(db, f.owner.session, command, p.runtime)).replay, true);
  assert.equal(p.mails.length, 1);
  const token = new URL(issued.link!).hash.slice(1);
  await assert.rejects(readInvitedContract(db, token));
  await assert.rejects(requestContractIdentityCode(db, { token, email: 'other@customer.invalid.test' }, p.runtime));
  const { grant } = await verify(token, p), view = await readInvitedContract(db, grant);
  assert.equal(view.content, f.data.row.content);
  const input = { documentId: view.documentId, contentHash: view.contentHash, name: view.signerName, consent: true };
  await assert.rejects(signInvitedContract(db, grant, { ...input, documentId: randomUUID() }, p.runtime));
  const result = await signInvitedContract(db, grant, input, p.runtime);
  assert.equal(result.kind, 'SIMULATED_NOT_QUALIFIED');
  await assert.rejects(signInvitedContract(db, grant, input, p.runtime));
  const evidence = await db.contractSigningEvidence.findUniqueOrThrow({ where: { id: result.evidenceId } });
  assert.equal(evidence.kind, 'SIMULATED_NOT_QUALIFIED');
  assert.equal(await db.contractSigningEvidence.count({ where: { documentId: f.created.id } }), 1);
  assert.equal((await readOperationalDocument(db, f.owner.session, f.created.id)).row.contentHash, f.data.row.contentHash);
  const artifact = await db.document.findUniqueOrThrow({ where: { id: evidence.artifactDocumentId } });
  await assert.rejects(readOrdinaryDocument(db, f.owner.session, artifact.id, null));
  const adminFile = await readOrdinaryDocument(db, f.admin.session, artifact.id, artifact.id + '-v1');
  assert.equal(bytesSha256(adminFile.bytes), evidence.artifactSha256);
  const accounting = await syntheticPerson(db, 'Amministrazione sintetica', 'amministrazione');
  await assert.rejects(readOrdinaryDocument(db, accounting.session, artifact.id, null));
  for (const actor of [f.owner.session, accounting.session]) {
    assert.equal(await db.$transaction(tx => canReadContractAttachment(tx, actor, { fileName: 'rinominato.pdf', sha256: evidence.artifactSha256 })), false);
  }
  assert.equal(await db.$transaction(tx => canReadContractAttachment(tx, f.admin.session, { fileName: 'rinominato.pdf', sha256: evidence.artifactSha256 })), true);
  await assert.rejects(db.document.update({ where: { id: artifact.id }, data: { checksum: '0'.repeat(64) } }));
  await assert.rejects(db.documentVersion.update({ where: { id: artifact.id + '-v1' }, data: { checksum: '0'.repeat(64) } }));
  await assert.rejects(db.contractSigningEvidence.update({ where: { id: evidence.id }, data: { artifactSha256: '0'.repeat(64) } }));
  const audit = await db.auditLog.findFirstOrThrow({ where: { entityId: f.created.id, event: 'contract_signature_simulated' } });
  assert.equal(audit.actorId, null);
  const serialized = JSON.stringify(await readContractWorkspace(db, f.owner.session, f.created.id));
  assert.ok(!serialized.includes(token) && !serialized.includes(grant));
});

test('revisions preserve prior text, invalidate links and recipient grants, and require a new confirmation', async () => {
  const f = await fixture(), p = provider(); await f.confirm();
  const issued = await inviteContractSigner(db, f.owner.session, f.invite({ delivery: 'LINK' }), p.runtime);
  const token = new URL(issued.link!).hash.slice(1), verified = await verify(token, p);
  const command = { commandId: randomUUID(), documentId: f.created.id, contentHash: f.data.row.contentHash,
    content: f.data.row.content + '\nClausola sintetica aggiornata.', reason: 'Correzione richiesta nella prova' };
  const revision = await reviseContract(db, f.owner.session, command);
  assert.equal((await reviseContract(db, f.owner.session, command)).replay, true);
  assert.equal((await readOperationalDocument(db, f.owner.session, f.created.id)).row.content, f.data.row.content);
  await assert.rejects(readInvitedContract(db, verified.grant));
  await assert.rejects(requestContractIdentityCode(db, { token, email: 'signer@customer.invalid.test' }, p.runtime));
  await assert.rejects(inviteContractSigner(db, f.owner.session, f.invite(), p.runtime));
  const current = await readOperationalDocument(db, f.owner.session, revision.id);
  assert.equal(current.decision, null);
  const newInvite = f.invite({ documentId: revision.id, contentHash: current.row.contentHash });
  await assert.rejects(inviteContractSigner(db, f.owner.session, newInvite, p.runtime));
  await f.confirm(revision.id);
  assert.ok((await inviteContractSigner(db, f.owner.session, newInvite, p.runtime)).link);
});

test('revocation, expiry, disabled owner and OTP limits deny the recipient on the server', async () => {
  const f = await fixture(), p = provider(); await f.confirm();
  const issued = await inviteContractSigner(db, f.owner.session, f.invite(), p.runtime), token = new URL(issued.link!).hash.slice(1);
  await requestContractIdentityCode(db, { token, email: 'signer@customer.invalid.test' }, p.runtime);
  const code = p.mails.at(-1)!.text.match(/\b[0-9]{8}\b/)![0];
  for (let i=0;i<5;i++) await assert.rejects(verifyContractIdentity(db, { token, code: '00000000' }));
  assert.equal((await db.contractSigningInvitation.findUniqueOrThrow({ where: { id: issued.invitationId } })).otpAttempts, 5);
  await assert.rejects(verifyContractIdentity(db, { token, code }));
  await revokeContractInvitation(db, f.owner.session, f.created.id, issued.invitationId);
  await assert.rejects(verifyContractIdentity(db, { token, code }));
  const again = await inviteContractSigner(db, f.owner.session, f.invite(), p.runtime);
  await db.user.update({ where: { id: f.owner.user.id }, data: { active: false } });
  await assert.rejects(requestContractIdentityCode(db, { token: new URL(again.link!).hash.slice(1), email: 'signer@customer.invalid.test' }, p.runtime));
  await db.user.update({ where: { id: f.owner.user.id }, data: { active: true } });
  const prior = await db.contractSigningInvitation.findUniqueOrThrow({ where: { id: again.invitationId } }), expiredToken = randomBytes(32).toString('base64url');
  await db.contractSigningInvitation.create({ data: { ...prior, id: randomUUID(), tokenHash: bytesSha256(expiredToken),
    createdAt: new Date(Date.now()-120_000), expiresAt: new Date(Date.now()-60_000) } });
  await assert.rejects(requestContractIdentityCode(db, { token: expiredToken, email: prior.recipient }, p.runtime));
});

test('uncertain mail is reconciled without a resend; no provider call after unauthorized action', async () => {
  const f = await fixture(), p = provider(); await f.confirm(); p.loseAcknowledgement();
  const issued = await inviteContractSigner(db, f.owner.session, f.invite(), p.runtime);
  assert.equal(issued.delivery, 'UNKNOWN');
  await assert.rejects(inviteContractSigner(db, f.owner.session, f.invite(), p.runtime));
  assert.equal(p.mails.length, 1);
  const mail = await db.contractSigningMail.findFirstOrThrow({ where: { invitationId: issued.invitationId } });
  await assert.rejects(reconcileContractMail(db, f.other.session, f.created.id, mail.id, p.runtime));
  assert.equal(await reconcileContractMail(db, f.owner.session, f.created.id, mail.id, p.runtime), true);
  assert.equal(p.mails.length, 1);
});

test('concurrent invite commands produce at most one invitation and one test email', async () => {
  const f = await fixture(), p = provider(); await f.confirm();
  const results = await Promise.allSettled([inviteContractSigner(db, f.owner.session, f.invite(), p.runtime), inviteContractSigner(db, f.owner.session, f.invite(), p.runtime)]);
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
  assert.equal(await db.contractSigningInvitation.count({ where: { documentId: f.created.id } }), 1);
  assert.equal(p.mails.length, 1);
});

test('provider original mismatch does not consume the grant or archive a signature', async () => {
  const f = await fixture(), p = provider(); await f.confirm();
  const issued = await inviteContractSigner(db, f.owner.session, f.invite(), p.runtime), { grant } = await verify(new URL(issued.link!).hash.slice(1), p);
  const view = await readInvitedContract(db, grant);
  const broken: ContractSigningRuntime = { adapter: { ...p.runtime.adapter, async sign(request) {
    return { ...simulatedSignature(request), originalSha256: '0'.repeat(64) };
  } } };
  await assert.rejects(signInvitedContract(db, grant, { documentId: view.documentId, contentHash: view.contentHash, name: view.signerName, consent: true }, broken));
  assert.equal(await db.contractSigningEvidence.count({ where: { documentId: f.created.id } }), 0);
  assert.equal((await readInvitedContract(db, grant)).documentId, view.documentId);
});

test('simulator fails closed outside explicit test environment', async () => {
  const f = await fixture(), p = provider(); await f.confirm();
  const before = process.env.CONTRACT_SIGNING_SIMULATION;
  process.env.CONTRACT_SIGNING_SIMULATION = '0';
  try { await assert.rejects(inviteContractSigner(db, f.owner.session, f.invite(), p.runtime)); }
  finally { process.env.CONTRACT_SIGNING_SIMULATION = before; }
  assert.equal(p.mails.length, 0);
  assert.equal(await db.contractSigningInvitation.count({ where: { documentId: f.created.id } }), 0);
});
