import { randomBytes, randomInt, randomUUID, timingSafeEqual } from 'node:crypto';
import { Prisma, type PrismaClient } from '@prisma/client';
import type { AuthSession } from './auth';
import { canonicalSha256 as hash } from './canonical-json';
import { admitOperationalDocumentInTransaction, admitContractOwnerSnapshot } from './operational-documents';
import { registerContractWorkspace } from './contract-workspace-registration';
import { ContractWorkflowError, canAccessOwnedContract, canOperateContractWorkspace, contractInvitationCommand,
  contractRevisionCommand, contractRecipient, contractSecret } from './contract-workspace-policy';
import { bytesSha256, assertContractSimulation, verifySimulatedSignature, type ContractSigningRuntime, type ContractMail } from './contract-signing-adapter';
import { renderOperationalPdf } from './operational-document-pdf';
import { storedDocumentSnapshot, validateDocumentAmounts } from './operational-document-contract';
import { withSerializableTransaction } from './serializable';
import { savePrivateDocumentFile, savePrivateContractValidationReport, readPrivateDocumentBounded } from './storage';
import { currentRecordUpdateUser } from './record-update-context';
import { lockInternalUser } from './internal-session-registry';
import { lockCommunicationDirectory } from './communication-directory-lock';

type Tx = Prisma.TransactionClient;
const json = (value: unknown): Prisma.InputJsonValue => JSON.parse(JSON.stringify(value));
function deny(): never { throw new ContractWorkflowError('DENIED'); }
async function clock(tx: Tx) {
  const [row] = await tx.$queryRawUnsafe<Array<{ now: Date }>>('SELECT clock_timestamp() AS now'); return row.now;
}
async function lock(tx: Tx, id: string) {
  await tx.$queryRawUnsafe('SELECT pg_advisory_xact_lock(hashtextextended($1,0))::text', 'contract-workspace:' + id);
}
function equalHash(a: string, b: string) { return /^[a-f0-9]{64}$/.test(a) && /^[a-f0-9]{64}$/.test(b) && timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex')); }
function originalPdf(row: { id: string; content: string }) {
  return renderOperationalPdf({ title: 'Contratto', content: row.content, reference: row.id, status: 'Versione originale per firma' });
}
async function admission(tx: Tx, actor: AuthSession, documentId: string, initialize = false) {
  const data = await admitOperationalDocumentInTransaction(tx, actor, documentId);
  if (data.row.kind !== 'CONTRACT' || !canOperateContractWorkspace(data.auth.actor)) deny();
  let revision = await tx.contractWorkspaceRevision.findUnique({ where: { documentId }, include: { workspace: true } });
  await lock(tx, revision?.workspaceId ?? documentId);
  if (!revision && initialize) {
    // Historical records remain immutable. Adoption adds a separate envelope.
    const author = await tx.user.findUnique({ where: { id: data.row.actorId } });
    const ownerId = author?.active && !author.deletedAt && ['commerciale', 'admin'].includes(author.role)
      ? author.id : data.auth.actor.role === 'admin' ? data.auth.actor.id : deny();
    await registerContractWorkspace(tx, documentId, ownerId);
    revision = await tx.contractWorkspaceRevision.findUnique({ where: { documentId }, include: { workspace: true } });
  }
  if (revision && !canAccessOwnedContract(data.auth.actor, revision.workspace.ownerId)) deny();
  await data.auth.finish();
  return { ...data, revision };
}
export async function readContractWorkspace(db: PrismaClient, actor: AuthSession, documentId: string) {
  return withSerializableTransaction(db, async tx => {
    const data = await admission(tx, actor, documentId);
    if (!data.revision) return null;
    const { workspace } = data.revision;
    const revisions = await tx.contractWorkspaceRevision.findMany({ where: { workspaceId: workspace.id }, orderBy: { revision: 'desc' } });
    const invitations = await tx.contractSigningInvitation.findMany({ where: { workspaceId: workspace.id }, orderBy: { createdAt: 'desc' },
      select: { id: true, documentId: true, recipient: true, signerName: true, expiresAt: true, revokedAt: true, consumedAt: true, verifiedAt: true, createdAt: true,
        mails: { select: { id: true, purpose: true, outcome: true, settledAt: true } },
        evidence: { select: { id: true, kind: true, originalSha256: true, artifactSha256: true, createdAt: true, artifactDocumentId: true } } } });
    await data.auth.finish();
    return { workspace, revisions, invitations };
  });
}
export async function reviseContract(db: PrismaClient, actor: AuthSession, raw: unknown) {
  const input = contractRevisionCommand.parse(raw);
  return withSerializableTransaction(db, async tx => {
    const data = await admission(tx, actor, input.documentId, true), revision = data.revision!;
    const existing = await tx.operationalDocument.findUnique({ where: { id: input.commandId } });
    if (existing) {
      if (existing.actorId !== data.auth.actor.id || existing.requestHash !== hash(input) || existing.sourceDocumentId !== input.documentId) deny();
      await data.auth.finish(); return { id: existing.id, replay: true };
    }
    if (revision.workspace.currentDocumentId !== input.documentId || data.row.contentHash !== input.contentHash) throw new ContractWorkflowError('STALE');
    if (input.content === data.row.content) throw new ContractWorkflowError('INCOMPLETE');
    // Corrections never alter the source record or the published template.
    const snapshot = storedDocumentSnapshot.parse({ ...data.snapshot, sourceDocumentId: input.documentId });
    const contentHash = hash({ content: input.content, snapshot });
    await tx.operationalDocument.create({ data: {
      id: input.commandId, actorId: data.auth.actor.id, sessionId: data.auth.registry.id, leadId: data.row.leadId,
      clientId: data.row.clientId, contractId: data.row.contractId, sourceDocumentId: data.row.id,
      templateCommandId: data.row.templateCommandId, kind: 'CONTRACT', sourceHash: data.row.contentHash,
      contentHash, requestHash: hash(input), snapshot: json(snapshot), content: input.content,
    } });
    await tx.contractWorkspaceRevision.create({ data: { documentId: input.commandId, workspaceId: revision.workspaceId, revision: revision.workspace.version + 1 } });
    await tx.contractWorkspace.update({ where: { id: revision.workspaceId }, data: { version: { increment: 1 }, currentDocumentId: input.commandId } });
    const now = await data.auth.finish();
    await tx.contractSigningInvitation.updateMany({ where: { workspaceId: revision.workspaceId, revokedAt: null },
      data: { revokedAt: now, grantHash: null, otpHash: null } });
    await tx.auditLog.create({ data: { actorId: data.auth.actor.id, entityType: 'ContractWorkspace', entityId: revision.workspaceId,
      event: 'contract_revision_created', after: { documentId: input.commandId, previousDocumentId: input.documentId, contentHash, reason: input.reason } } });
    await data.auth.finish(); return { id: input.commandId, replay: false };
  });
}
export async function archiveContractWorkspaceFile(tx: Tx, input: { id: string; bytes: Uint8Array; clientId: string; actorId: string; title: string;
  format?: 'PDF' | 'VALIDATION_JSON' }) {
  const checksum = bytesSha256(input.bytes);
  const report = input.format === 'VALIDATION_JSON';
  const fileName = report ? 'verifica-contratto.json' : 'contratto.pdf', mimeType = report ? 'application/json' : 'application/pdf';
  const existing = await tx.document.findUnique({ where: { id: input.id } });
  if (existing) {
    if (existing.clientId !== input.clientId || existing.documentCategory !== 'contratto'
      || existing.fileName !== fileName || existing.mimeType !== mimeType || existing.checksum !== checksum
      || !Buffer.from(await readPrivateDocumentBounded(existing.storagePath, report ? 100_000 : 2 * 1024 * 1024)).equals(Buffer.from(input.bytes)))
      throw new ContractWorkflowError('INTEGRITY');
    return existing.id;
  }
  const file = report
    ? await savePrivateContractValidationReport({ bytes: input.bytes, clientId: input.clientId, storageToken: bytesSha256(input.id) })
    : await savePrivateDocumentFile({ file: new File([new Uint8Array(input.bytes)], fileName, { type: mimeType }),
      fileName, clientId: input.clientId, storageToken: bytesSha256(input.id) });
  await tx.document.create({ data: { id: input.id, clientId: input.clientId, serviceArea: 'contratti', documentCategory: 'contratto',
    type: 'contratto', title: input.title, fileName, mimeType, sizeBytes: file.sizeBytes,
    storagePath: file.storagePath, checksum, uploadedById: input.actorId, containsSensitiveData: true } });
  await tx.documentVersion.create({ data: { id: input.id + '-v1', documentId: input.id, version: 1, storagePath: file.storagePath, checksum } });
  return input.id;
}
const archive = archiveContractWorkspaceFile;
async function dispatchMail(db: PrismaClient, runtime: ContractSigningRuntime, message: ContractMail) {
  // Durable intent precedes the external boundary. PENDING/UNKNOWN are never retried.
  try {
    const receipt = await runtime.adapter.sendMail(message);
    if (receipt.outcome !== 'SIMULATED_ACCEPTED' || !/^simulated:[a-f0-9-]{36}$/.test(receipt.receipt)) throw new ContractWorkflowError('INTEGRITY');
    await db.contractSigningMail.update({ where: { id: message.id }, data: { outcome: receipt.outcome, providerReceipt: receipt.receipt, settledAt: new Date() } });
    return receipt.outcome;
  } catch {
    await db.contractSigningMail.update({ where: { id: message.id }, data: { outcome: 'UNKNOWN' } });
    return 'UNKNOWN';
  }
}
export async function inviteContractSigner(db: PrismaClient, actor: AuthSession, raw: unknown, runtime: ContractSigningRuntime) {
  const input = contractInvitationCommand.parse(raw);
  await assertContractSimulation(db);
  const token = randomBytes(32).toString('base64url'), tokenHash = bytesSha256(token);
  const link = new URL('/contract-signing', process.env.APP_ORIGIN).toString() + '#' + token;
  const result = await withSerializableTransaction(db, async tx => {
    const data = await admission(tx, actor, input.documentId, true), revision = data.revision!;
    const previous = await tx.contractSigningInvitation.findUnique({ where: { id: input.commandId } });
    if (previous) {
      if (previous.requestHash !== hash(input) || previous.actorId !== data.auth.actor.id || previous.sessionId !== data.auth.registry.id) deny();
      await data.auth.finish(); return { replay: true, mailId: null };
    }
    if (revision.workspace.currentDocumentId !== input.documentId || data.row.contentHash !== input.contentHash) throw new ContractWorkflowError('STALE');
    if (!data.clientId || data.snapshot.missing.length || !data.snapshot.termsConfirmed) throw new ContractWorkflowError('INCOMPLETE');
    validateDocumentAmounts(data.snapshot.fields);
    const decision = await tx.operationalDocumentDecision.findUnique({ where: { documentId: data.row.id } });
    if (!decision || decision.contentHash !== input.contentHash) throw new ContractWorkflowError('INCOMPLETE');
    const active = await tx.contractSigningInvitation.count({ where: { workspaceId: revision.workspaceId, documentId: data.row.id, revokedAt: null,
      OR: [{ expiresAt: { gt: await data.auth.finish() } }, { mails: { some: { outcome: { in: ['PENDING', 'UNKNOWN'] } } } }] } });
    if (active) throw new ContractWorkflowError('STALE');
    const now = await data.auth.finish();
    await archive(tx, { id: 'contract-original-' + data.row.id, bytes: originalPdf(data.row), clientId: data.clientId,
      actorId: data.auth.actor.id, title: 'Originale contratto · revisione ' + revision.revision });
    await tx.contractSigningInvitation.create({ data: { id: input.commandId, workspaceId: revision.workspaceId, documentId: data.row.id,
      actorId: data.auth.actor.id, sessionId: data.auth.registry.id, requestHash: hash(input), recipient: input.recipient,
      signerName: input.signerName, tokenHash, expiresAt: new Date(now.getTime() + input.expiresInDays * 86400_000) } });
    const mailId = input.delivery === 'EMAIL' ? randomUUID() : null;
    if (mailId) await tx.contractSigningMail.create({ data: { id: mailId, invitationId: input.commandId, purpose: 'INVITATION', outcome: 'PENDING' } });
    await tx.auditLog.create({ data: { actorId: data.auth.actor.id, entityType: 'ContractWorkspace', entityId: revision.workspaceId,
      event: 'contract_signing_invited', after: { invitationId: input.commandId, documentId: data.row.id, recipientSha256: bytesSha256(input.recipient),
        delivery: input.delivery, contentHash: input.contentHash } } });
    await data.auth.finish(); return { replay: false, mailId };
  });
  const delivery = result.mailId ? await dispatchMail(db, runtime, { id: result.mailId, recipient: input.recipient, purpose: 'INVITATION',
    subject: 'Contratto FAI · invito di prova', text: 'Prova isolata. Leggi la versione e verifica la tua email prima della firma simulata: ' + link }) : null;
  return { invitationId: input.commandId, replay: result.replay, link: result.replay ? null : link, delivery };
}
export async function revokeContractInvitation(db: PrismaClient, actor: AuthSession, documentId: string, invitationId: string) {
  return withSerializableTransaction(db, async tx => {
    const data = await admission(tx, actor, documentId), invitation = await tx.contractSigningInvitation.findUnique({ where: { id: invitationId } });
    if (!invitation || invitation.workspaceId !== data.revision?.workspaceId) deny();
    if (!invitation.revokedAt) {
      await tx.contractSigningInvitation.update({ where: { id: invitationId }, data: { revokedAt: await data.auth.finish(), grantHash: null, otpHash: null } });
      await tx.auditLog.create({ data: { actorId: data.auth.actor.id, entityType: 'ContractWorkspace', entityId: invitation.workspaceId,
        event: 'contract_signing_revoked', after: { invitationId } } });
    }
    await data.auth.finish(); return { revoked: true };
  });
}
export async function reconcileContractMail(db: PrismaClient, actor: AuthSession, documentId: string, mailId: string, runtime: ContractSigningRuntime) {
  await assertContractSimulation(db);
  return withSerializableTransaction(db, async tx => {
    const data = await admission(tx, actor, documentId);
    const mail = await tx.contractSigningMail.findUnique({ where: { id: mailId }, include: { invitation: true } });
    if (!mail || mail.invitation.workspaceId !== data.revision?.workspaceId) deny();
    if (mail.outcome === 'SIMULATED_ACCEPTED') return true;
    const receipt = await runtime.adapter.reconcileMail(mailId);
    if (!receipt || receipt.outcome !== 'SIMULATED_ACCEPTED' || receipt.receipt !== 'simulated:' + mailId) return false;
    await tx.contractSigningMail.update({ where: { id: mailId }, data: { outcome: receipt.outcome, providerReceipt: receipt.receipt, settledAt: await data.auth.finish() } });
    await data.auth.finish(); return true;
  });
}
async function recipientAdmission(tx: Tx, secret: string, grant: boolean) {
  const parsed = contractSecret.parse(secret), digest = bytesSha256(parsed);
  const initial = await tx.contractSigningInvitation.findFirst({ where: grant ? { grantHash: digest } : { tokenHash: digest } });
  if (!initial) deny();
  const workspace = await tx.contractWorkspace.findUnique({ where: { id: initial.workspaceId } }); if (!workspace) deny();
  // Same directory -> user -> workspace order as an internal command.
  await lockCommunicationDirectory(tx); await lockInternalUser(tx, workspace.ownerId);
  const owner = await currentRecordUpdateUser(tx, workspace.ownerId); if (!owner || !canOperateContractWorkspace(owner)) deny();
  await lock(tx, workspace.id);
  const current = await tx.contractWorkspace.findUnique({ where: { id: workspace.id } });
  const invitation = await tx.contractSigningInvitation.findUniqueOrThrow({ where: { id: initial.id } });
  const now = await clock(tx);
  if (!equalHash(grant ? invitation.grantHash ?? '' : invitation.tokenHash, digest)
    || current?.currentDocumentId !== invitation.documentId || current.ownerId !== workspace.ownerId
    || invitation.revokedAt || invitation.consumedAt || invitation.expiresAt <= now
    || grant && (!invitation.verifiedAt || !invitation.grantExpiresAt || invitation.grantExpiresAt <= now)) deny();
  const data = await admitContractOwnerSnapshot(tx, owner, invitation.documentId);
  if (!data.clientId) deny();
  return { invitation, workspace, owner, ...data, now };
}
export async function requestContractIdentityCode(db: PrismaClient, raw: { token: string; email: string }, runtime: ContractSigningRuntime) {
  await assertContractSimulation(db);
  const email = contractRecipient.parse(raw.email), code = String(randomInt(10000000, 100000000));
  const result = await withSerializableTransaction(db, async tx => {
    const data = await recipientAdmission(tx, raw.token, false), invitation = data.invitation;
    if (!equalHash(bytesSha256(email), bytesSha256(invitation.recipient))) deny();
    if (invitation.otpRequests >= 5 || invitation.otpRequestedAt && data.now.getTime() - invitation.otpRequestedAt.getTime() < 60_000)
      throw new ContractWorkflowError('RATE_LIMITED');
    if (await tx.contractSigningMail.count({ where: { invitationId: invitation.id, outcome: { in: ['PENDING', 'UNKNOWN'] } } }))
      throw new ContractWorkflowError('UNKNOWN');
    const id = randomUUID();
    await tx.contractSigningInvitation.update({ where: { id: invitation.id }, data: {
      otpHash: bytesSha256(invitation.tokenHash + ':' + code), otpExpiresAt: new Date(data.now.getTime() + 10 * 60_000),
      otpAttempts: 0, otpRequests: { increment: 1 }, otpRequestedAt: data.now, grantHash: null, grantExpiresAt: null,
    } });
    await tx.contractSigningMail.create({ data: { id, invitationId: invitation.id, purpose: 'IDENTITY_CODE', outcome: 'PENDING' } });
    return { id, recipient: invitation.recipient };
  });
  return { outcome: await dispatchMail(db, runtime, { ...result, purpose: 'IDENTITY_CODE',
    subject: 'Verifica destinatario contratto · prova', text: 'Codice personale di prova: ' + code + '. Scade tra 10 minuti.' }) };
}
export async function verifyContractIdentity(db: PrismaClient, raw: { token: string; code: string }) {
  await assertContractSimulation(db);
  const grant = randomBytes(32).toString('base64url');
  const result = await withSerializableTransaction(db, async tx => {
    const data = await recipientAdmission(tx, raw.token, false), invitation = data.invitation;
    if (!invitation.otpHash || !invitation.otpExpiresAt || invitation.otpExpiresAt <= data.now || invitation.otpAttempts >= 5) deny();
    if (!/^[0-9]{8}$/.test(raw.code) || !equalHash(bytesSha256(invitation.tokenHash + ':' + raw.code), invitation.otpHash)) {
      await tx.contractSigningInvitation.update({ where: { id: invitation.id }, data: { otpAttempts: { increment: 1 } } });
      return { accepted: false };
    }
    await tx.contractSigningInvitation.update({ where: { id: invitation.id }, data: { otpHash: null, verifiedAt: data.now,
      grantHash: bytesSha256(grant), grantExpiresAt: new Date(data.now.getTime() + 15 * 60_000) } });
    return { accepted: true };
  });
  if (!result.accepted) deny();
  return { grant };
}
export async function readInvitedContract(db: PrismaClient, grant: string) {
  await assertContractSimulation(db);
  return withSerializableTransaction(db, async tx => {
    const data = await recipientAdmission(tx, grant, true);
    return { documentId: data.row.id, contentHash: data.row.contentHash, content: data.row.content,
      signerName: data.invitation.signerName, recipient: data.invitation.recipient, expiresAt: data.invitation.expiresAt,
      simulation: true as const };
  });
}
export async function signInvitedContract(db: PrismaClient, grant: string, input: { documentId: string; contentHash: string; name: string; consent: boolean }, runtime: ContractSigningRuntime) {
  await assertContractSimulation(db);
  return withSerializableTransaction(db, async tx => {
    const data = await recipientAdmission(tx, grant, true);
    if (!input.consent || input.documentId !== data.row.id || input.contentHash !== data.row.contentHash
      || input.name.trim() !== data.invitation.signerName) deny();
    const original = originalPdf(data.row), source = await tx.document.findUnique({ where: { id: 'contract-original-' + data.row.id } });
    if (!source || source.checksum !== bytesSha256(original)
      || !Buffer.from(await readPrivateDocumentBounded(source.storagePath, 2 * 1024 * 1024)).equals(original)) throw new ContractWorkflowError('INTEGRITY');
    const request = { requestId: data.invitation.id, versionId: data.row.id, original,
      originalSha256: bytesSha256(original), recipientSha256: bytesSha256(data.invitation.recipient), acceptedAt: data.now.toISOString() };
    // Only the side-effect-free simulator is admitted in this milestone. A real
    // remote provider needs a durable intent/reconciliation protocol before activation.
    const signed = await runtime.adapter.sign(request); verifySimulatedSignature(request, signed);
    if (data.invitation.expiresAt <= await clock(tx) || data.invitation.grantExpiresAt! <= await clock(tx)) deny();
    const artifactDocumentId = await archive(tx, { id: 'contract-simulated-' + data.invitation.id, bytes: signed.signedBytes,
      clientId: data.clientId!, actorId: data.workspace.ownerId, title: 'Firma simulata — non qualificata' });
    const id = randomUUID(), evidenceSha256 = hash(signed.evidence);
    await tx.contractSigningEvidence.create({ data: { id, invitationId: data.invitation.id, documentId: data.row.id, artifactDocumentId,
      originalSha256: request.originalSha256, artifactSha256: signed.artifactSha256, evidenceSha256, kind: signed.kind, evidence: json(signed.evidence) } });
    if (data.invitation.expiresAt <= await clock(tx) || data.invitation.grantExpiresAt! <= await clock(tx)) deny();
    await tx.contractSigningInvitation.update({ where: { id: data.invitation.id }, data: { consumedAt: await clock(tx), grantHash: null, otpHash: null } });
    // The signer is external: never impersonate the operator in the audit.
    await tx.auditLog.create({ data: { actorId: null, entityType: 'ContractWorkspace', entityId: data.workspace.id,
      event: 'contract_signature_simulated', after: { invitationId: data.invitation.id, evidenceId: id, evidenceSha256,
        kind: signed.kind, originalSha256: request.originalSha256, artifactSha256: signed.artifactSha256 } } });
    return { evidenceId: id, kind: signed.kind };
  }, { timeout: 30_000 });
}
