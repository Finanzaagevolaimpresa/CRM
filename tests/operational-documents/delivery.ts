import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID, createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PrismaClient, type OrdinaryEmailAuthority } from '@prisma/client';
import { documentFixture } from './fixture';
import { clientProof } from '../selective-clients/fixtures';
import { assertAiOrchestratorEphemeralDatabaseIdentity } from '../db/ai-orchestrator-db-test-guard';
import { confirmOperationalDocument, createOperationalProforma, readOperationalDocument } from '../../src/lib/operational-documents';
import { prepareOperationalProformaEmail, readOperationalDocumentDelivery, recordOperationalProformaArchive } from '../../src/lib/operational-document-delivery';
import { submitApprovedMessage } from '../../src/lib/approved-communications';
import { previewDriveFolder, confirmDriveFolder, driveFolderSetup, readDriveFolder } from '../../src/lib/drive-folder-library';
import type { DriveFolderDetails } from '../../src/lib/drive-folder-contract';
import { readPrivateDocumentBounded } from '../../src/lib/storage';
import { canAccessFinancialDocument } from '../../src/lib/financial-document-access';
import { proformaGenerationDeliveryNotice, renderOperationalProformaPdf } from '../../src/lib/operational-document-pdf';
import { convertUnlinkedLeadToClient } from '../../src/lib/lead-client-access';
import { romeDateTimeInput } from '../../src/lib/rome-date-time';
import { actualArchiveAction, DocumentActionRedirect } from './action-harness';

const db = new PrismaClient(), enabled = process.env.RUN_DB_TESTS === '1', options = { skip: !enabled };
let f: Awaited<ReturnType<typeof documentFixture>>, previousAuthority: OrdinaryEmailAuthority | null, mailboxId: string;
before(async () => {
  if (!enabled) return;
  await assertAiOrchestratorEphemeralDatabaseIdentity(db); f = await documentFixture(db);
  mailboxId = (await db.communicationMailbox.findUniqueOrThrow({ where: { address: 'assistenza@finanzaagevolaimpresa.it' } })).id;
  previousAuthority = await db.ordinaryEmailAuthority.findUnique({ where: { id: 'ordinary-email' } });
  mkdirSync('test-results/operational-documents', { recursive: true });
  writeFileSync(join('test-results/operational-documents', 'authority-' + f.admin.user.id + '.json'), JSON.stringify(previousAuthority));
  await db.ordinaryEmailAuthority.upsert({ where: { id: 'ordinary-email' }, create: { id: 'ordinary-email', userId: f.admin.user.id, mailboxId, enabled: true },
    update: { userId: f.admin.user.id, mailboxId, enabled: true, revision: { increment: 1 } } });
});
after(async () => {
  if (enabled && f) {
    const current = await db.ordinaryEmailAuthority.findUnique({ where: { id: 'ordinary-email' } });
    assert.equal(current?.userId, f.admin.user.id, 'The isolated authority fixture must not overlap another suite');
    if (previousAuthority) await db.ordinaryEmailAuthority.update({ where: { id: 'ordinary-email' }, data: { ...previousAuthority, revision: { increment: 1 } } });
    else await db.ordinaryEmailAuthority.update({ where: { id: 'ordinary-email' }, data: { enabled: false, revision: { increment: 1 } } });
  }
  await db.$disconnect();
});
async function proforma(confirm = true, fixture = f) {
  const contract = await fixture.create(), source = await readOperationalDocument(db, fixture.owner.session, contract.id);
  await confirmOperationalDocument(db, fixture.owner.session, { commandId: randomUUID(), documentId: contract.id, contentHash: source.row.contentHash, confirmed: true });
  const made = await createOperationalProforma(db, fixture.owner.session, { commandId: randomUUID(), documentId: contract.id, contentHash: source.row.contentHash,
    templateCommandId: fixture.proformaPublication.commandId, dueDate: '2027-04-30', confirmed: true });
  const data = await readOperationalDocument(db, f.admin.session, made.id);
  if (confirm) await confirmOperationalDocument(db, f.admin.session, { commandId: randomUUID(), documentId: made.id, contentHash: data.row.contentHash, confirmed: true });
  return data;
}
const emailInput = (row: { id: string; contentHash: string }) => ({ commandId: randomUUID(), documentId: row.id, contentHash: row.contentHash, confirmed: true,
  mailboxId, to: 'cliente-sintetico@invalid.test', subject: 'Proforma sintetica da approvare', body: 'Allegato sintetico per prova isolata, nessun invio reale.' });
async function folder(clientId: string, people = [f.admin.user.id], technicalContentReviewed = false,
  context: Partial<Pick<DriveFolderDetails, 'url' | 'practiceId'>> = {}) {
  const id = randomUUID(), details = { clientId, title: 'Archivio proforma sintetico', url: 'https://drive.google.com/drive/folders/synthetic_archive_' + id.replaceAll('-', ''),
    people, technicalContentReviewed, expiresAt: null, ...context };
  for (const [version, operation] of (['SAVE_DRAFT', 'ACTIVATE'] as const).entries()) {
    const command = { protocol: 'DRIVE_FOLDER_REFERENCE_V1', commandId: randomUUID(), folderId: id, expectedVersion: version, operation, details };
    const preview = await previewDriveFolder(db, f.admin.session, command);
    await confirmDriveFolder(db, f.admin.session, command, preview.digest, clientProof(f.admin));
  }
  return id;
}
test('proforma confermata prepara una sola bozza nativa con esatto PDF finanziario e nessun invio', options, async () => {
  const data = await proforma(), input = emailInput(data.row);
  await assert.rejects(prepareOperationalProformaEmail(db, f.owner.session, input, clientProof(f.owner)));
  await assert.rejects(prepareOperationalProformaEmail(db, f.technical.session, input, clientProof(f.technical)));
  const first = await prepareOperationalProformaEmail(db, f.admin.session, input, clientProof(f.admin));
  const again = await prepareOperationalProformaEmail(db, f.admin.session, { ...input, commandId: randomUUID() }, clientProof(f.admin));
  assert.equal(first.messageId, again.messageId); assert(again.replay);
  await assert.rejects(prepareOperationalProformaEmail(db, f.admin.session, { ...input, commandId: randomUUID(), to: 'diverso@invalid.test' }, clientProof(f.admin)));
  const message = await db.approvedCommunication.findUniqueOrThrow({ where: { id: first.messageId }, include: { versions: true } });
  assert.equal(message.state, 'DRAFT'); assert.equal(message.versions.length, 1);
  const snapshot = message.versions[0].snapshot as { attachments: { documentId: string; versionId: string; sha256: string }[] };
  assert.equal(snapshot.attachments.length, 1);
  const attachment = await db.document.findUniqueOrThrow({ where: { id: snapshot.attachments[0].documentId } });
  assert.equal(attachment.documentCategory, 'fattura'); assert.equal(await canAccessFinancialDocument(db, f.owner.session, attachment), false);
  const bytes = await readPrivateDocumentBounded(attachment.storagePath, 5_000_000);
  assert(data.row.content.endsWith(proformaGenerationDeliveryNotice));
  assert(bytes.equals(renderOperationalProformaPdf(data.row)));
  assert.equal(createHash('sha256').update(bytes).digest('hex'), snapshot.attachments[0].sha256); assert(bytes.subarray(0,5).equals(Buffer.from('%PDF-')));
  assert.equal(await db.communicationAttempt.count({ where: { messageId: first.messageId } }), 0);
  assert.equal(await db.ordinaryEmailAttempt.count({ where: { messageId: first.messageId } }), 0);
  const view = await readOperationalDocumentDelivery(db, f.admin.session, data.row.id);
  assert.equal(view.email?.native?.state, 'DRAFT'); assert.equal(view.email?.native?.receipts.length, 0);
  assert.equal((await readOperationalDocumentDelivery(db, f.owner.session, data.row.id)).email?.native, null);
  await submitApprovedMessage(db, f.admin.session, { messageId: message.id, expectedRevision: 1, snapshotHash: message.versions[0].snapshotHash });
  assert.equal((await readOperationalDocumentDelivery(db, f.admin.session, data.row.id)).email?.native?.state, 'PENDING');
  assert(bytes.equals(renderOperationalProformaPdf((await readOperationalDocument(db, f.admin.session, data.row.id)).row)));
  assert.equal((await readOperationalDocumentDelivery(db, f.admin.session, data.row.id)).pdfSha256, snapshot.attachments[0].sha256);
  assert.equal(await db.communicationApproval.count({ where: { versionId: message.versions[0].id } }), 0);
});
test('proforma non confermata e operatore senza autorità posta non producono bozze', options, async () => {
  const data = await proforma(false), input = emailInput(data.row);
  await assert.rejects(prepareOperationalProformaEmail(db, f.admin.session, input, clientProof(f.admin)));
  assert.equal((await readOperationalDocumentDelivery(db, f.admin.session, data.row.id)).email, null);
  const confirmed = await proforma();
  const actor = await documentFixture(db);
  await assert.rejects(prepareOperationalProformaEmail(db, actor.admin.session, emailInput(confirmed.row), clientProof(actor.admin)));
  assert.equal((await readOperationalDocumentDelivery(db, f.admin.session, confirmed.row.id)).email, null);
});
test('archivio Drive richiede hash, cartella del cliente ed evidenza; il link resta nel perimetro attuale', options, async () => {
  const data = await proforma(), folderId = await folder(f.client.id), view = await readOperationalDocumentDelivery(db, f.admin.session, data.row.id);
  const input = { commandId: randomUUID(), documentId: data.row.id, contentHash: data.row.contentHash, confirmed: true, folderId,
    fileUrl: 'https://drive.google.com/file/d/synthetic_archived_pdf_' + randomUUID().replaceAll('-', '') + '/view', pdfSha256: view.pdfSha256,
    evidence: 'Prova sintetica: hash, cartella e accessi verificati nel fixture; nessuna richiesta Google.', occurredAt: new Date(Date.now() - 1000).toISOString(), folderMembershipConfirmed: true, accessConfirmed: true };
  await assert.rejects(recordOperationalProformaArchive(db, f.admin.session, { ...input, pdfSha256: '0'.repeat(64) }, clientProof(f.admin)));
  await assert.rejects(recordOperationalProformaArchive(db, f.admin.session, { ...input, accessConfirmed: false }, clientProof(f.admin)));
  const wrongClient = await db.client.create({ data: { type: 'societa', displayName: 'Archivio diverso sintetico' } });
  await assert.rejects(recordOperationalProformaArchive(db, f.admin.session, { ...input, folderId: await folder(wrongClient.id) }, clientProof(f.admin)));
  await db.userPermissionOverride.create({ data: { userId: f.technical.user.id, permission: 'drive_folders.read', allowed: true } });
  const technicalFolder = await folder(f.client.id, [f.technical.user.id], true);
  await assert.rejects(recordOperationalProformaArchive(db, f.admin.session, { ...input, folderId: technicalFolder }, clientProof(f.admin)));
  for (const technicalOnPractice of [true, false]) {
    const sourceId = technicalOnPractice ? folderId : technicalFolder;
    const source = (await driveFolderSetup(db, f.admin.session, sourceId)).current!;
    const practice = await db.technicalPractice.create({ data: { clientId: f.client.id, title: 'Pratica archivio condiviso sintetica',
      practiceType: 'synthetic', targetEntity: 'synthetic', technicalOwnerId: f.technical.user.id, createdById: f.admin.user.id } });
    const aliasId = await folder(f.client.id, [technicalOnPractice ? f.technical.user.id : f.admin.user.id], true,
      { practiceId: practice.id, url: source.details.url.replace('/drive/folders/', '/drive/u/2/folders/') + '?resourcekey=synthetic_alias_key' });
    assert.equal((await readDriveFolder(db, f.technical.session, technicalOnPractice ? aliasId : sourceId)).id, technicalOnPractice ? aliasId : sourceId);
    const rejected = { ...input, commandId: randomUUID(), folderId: technicalOnPractice ? sourceId : aliasId };
    await assert.rejects(recordOperationalProformaArchive(db, f.admin.session, rejected, clientProof(f.admin)), /DENIED/);
    assert.equal(await db.adminRecordRevision.count({ where: { commandId: rejected.commandId } }), 0);
    assert.equal((await readOperationalDocumentDelivery(db, f.admin.session, data.row.id)).archives.length, 0);
    if (technicalOnPractice) {
      const disableAlias = { protocol: 'DRIVE_FOLDER_REFERENCE_V1', commandId: randomUUID(), folderId: aliasId, expectedVersion: 2, operation: 'DISABLE' };
      const aliasPreview = await previewDriveFolder(db, f.admin.session, disableAlias);
      await confirmDriveFolder(db, f.admin.session, disableAlias, aliasPreview.digest, clientProof(f.admin));
    }
  }
  await recordOperationalProformaArchive(db, f.admin.session, input, clientProof(f.admin));
  assert((await recordOperationalProformaArchive(db, f.admin.session, { ...input, commandId: randomUUID() }, clientProof(f.admin))).replay);
  assert.equal((await readOperationalDocumentDelivery(db, f.admin.session, data.row.id)).archives.length, 1);
  assert.equal((await readOperationalDocumentDelivery(db, f.owner.session, data.row.id)).archives.length, 0);
  await assert.rejects(readOperationalDocumentDelivery(db, f.technical.session, data.row.id));
  const row = await db.adminRecordRevision.findUniqueOrThrow({ where: { commandId: input.commandId } });
  await assert.rejects(db.adminRecordRevision.update({ where: { commandId: row.commandId }, data: { reason: 'tampered' } }));
  const disable = { protocol: 'DRIVE_FOLDER_REFERENCE_V1', commandId: randomUUID(), folderId, expectedVersion: 2, operation: 'DISABLE' };
  const preview = await previewDriveFolder(db, f.admin.session, disable);
  await confirmDriveFolder(db, f.admin.session, disable, preview.digest, clientProof(f.admin));
  assert.equal((await readOperationalDocumentDelivery(db, f.admin.session, data.row.id)).archives.length, 0);
});

test('proforma precedente alla conversione nativa prepara bozza e archivio per il medesimo cliente senza cambiare PDF', options, async () => {
  const leadCase = await documentFixture(db, undefined, { unlinked: true }), data = await proforma(true, leadCase);
  const bytes = renderOperationalProformaPdf(data.row);
  assert.equal(data.row.clientId, null);
  await assert.rejects(prepareOperationalProformaEmail(db, f.admin.session, emailInput(data.row), clientProof(f.admin)), /DENIED/);
  const converted = await convertUnlinkedLeadToClient(db, leadCase.owner.session, { id: leadCase.lead.id, type: 'societa', expectedVersion: leadCase.lead.updatedAt.toISOString() });
  assert(converted);
  const first = await prepareOperationalProformaEmail(db, f.admin.session, emailInput(data.row), clientProof(f.admin));
  const message = await db.approvedCommunication.findUniqueOrThrow({ where: { id: first.messageId }, include: { versions: true } });
  assert.equal(message.clientId, converted.id); assert.equal(message.state, 'DRAFT');
  const attachment = (message.versions[0].snapshot as { attachments: { documentId: string }[] }).attachments[0];
  const document = await db.document.findUniqueOrThrow({ where: { id: attachment.documentId } });
  assert.equal(document.clientId, converted.id);
  assert(bytes.equals(await readPrivateDocumentBounded(document.storagePath, 5_000_000)));
  const view = await readOperationalDocumentDelivery(db, f.admin.session, data.row.id);
  assert.equal(view.email?.native?.state, 'DRAFT');
  await recordOperationalProformaArchive(db, f.admin.session, { commandId: randomUUID(), documentId: data.row.id,
    contentHash: data.row.contentHash, confirmed: true, folderId: await folder(converted.id),
    fileUrl: 'https://drive.google.com/file/d/synthetic_converted_' + randomUUID().replaceAll('-', '') + '/view', pdfSha256: view.pdfSha256,
    evidence: 'Evidenza sintetica sul cliente nato dal medesimo lead; nessun upload.', occurredAt: new Date(Date.now() - 1000).toISOString(), folderMembershipConfirmed: true, accessConfirmed: true }, clientProof(f.admin));
  assert.equal((await readOperationalDocumentDelivery(db, f.admin.session, data.row.id)).archives.length, 1);
  assert.deepEqual((await readOperationalDocument(db, f.admin.session, data.row.id)).row, data.row);
  assert.equal(await db.communicationAttempt.count({ where: { messageId: first.messageId } }), 0);
  assert.equal(await db.ordinaryEmailAttempt.count({ where: { messageId: first.messageId } }), 0);
});

test('azione archivio con server UTC persiste ora Roma invernale/estiva/DST e appena trascorsa, rifiuta futuro e gap senza scritture', options, async () => {
  const data = await proforma(), folderId = await folder(f.client.id), view = await readOperationalDocumentDelivery(db, f.admin.session, data.row.id);
  const action = actualArchiveAction(db, f.admin.session, clientProof(f.admin)), previousZone = process.env.TZ;
  const justOccurred = new Date(Math.floor((Date.now() - 60_000) / 1000) * 1000).toISOString();
  const base = { documentId: data.row.id, contentHash: data.row.contentHash, confirmed: 'on', folderId, pdfSha256: view.pdfSha256,
    evidence: 'Evidenza sintetica di data e hash del PDF, senza accesso al provider.', folderMembershipConfirmed: 'on', accessConfirmed: 'on', occurredAtTimeZone: 'Europe/Rome' };
  function command(local: string, choice = '') {
    const form = new FormData();
    for (const [key, value] of Object.entries({ ...base, commandId: randomUUID(), occurredAt: local, occurredAtInstant: choice,
      fileUrl: 'https://drive.google.com/file/d/synthetic_time_' + randomUUID().replaceAll('-', '') + '/view' })) form.set(key, value);
    return form;
  }
  try {
    process.env.TZ = 'UTC';
    for (const [local, choice, expected] of [
      ['2025-01-07T10:00', '', '2025-01-07T09:00:00.000Z'], ['2025-07-07T10:00', '', '2025-07-07T08:00:00.000Z'],
      ['2025-10-26T02:30', '2025-10-26T00:30:00.000Z', '2025-10-26T00:30:00.000Z'],
      ['2025-10-26T02:30', '2025-10-26T01:30:00.000Z', '2025-10-26T01:30:00.000Z'],
      [romeDateTimeInput(justOccurred), justOccurred, justOccurred],
    ]) {
      const form = command(local, choice);
      await assert.rejects(action({ error: null }, form), DocumentActionRedirect);
      const saved = (await readOperationalDocumentDelivery(db, f.admin.session, data.row.id)).archives.find(row => row.commandId === form.get('commandId'));
      assert(saved); assert.equal(saved.occurredAt, expected);
    }
    const history = await db.adminRecordRevision.findMany({ where: { model: 'OperationalDocumentDelivery', recordId: data.row.id }, orderBy: { commandId: 'asc' } });
    assert.equal(history.length, 5);
    for (const form of [command('2025-03-30T02:30'), command('2025-10-26T02:30'),
      command(romeDateTimeInput(new Date(Date.now() + 300_000)))]) {
      assert((await action({ error: null }, form)).error);
      assert.deepEqual(await db.adminRecordRevision.findMany({ where: { model: 'OperationalDocumentDelivery', recordId: data.row.id }, orderBy: { commandId: 'asc' } }), history);
    }
    assert.equal((await readOperationalDocumentDelivery(db, f.admin.session, data.row.id)).archives.length, 5);
  } finally { if (previousZone === undefined) delete process.env.TZ; else process.env.TZ = previousZone; }
});
