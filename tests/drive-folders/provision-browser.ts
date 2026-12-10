import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import bcrypt from 'bcryptjs';
import { PrismaClient } from '@prisma/client';
import { syntheticAuthority, syntheticPerson } from '../selective-sharing/fixtures';
import { assertAiOrchestratorEphemeralDatabaseIdentity } from '../db/ai-orchestrator-db-test-guard';
import { revokeAllInternalSessions, assertRegistryActivationReady } from '../../src/lib/internal-session-registry';
import { assignTechnical } from '../technical-assignments/fixtures';
import { previewDriveFolder, confirmDriveFolder } from '../../src/lib/drive-folder-library';
import { leadProof } from '../selective-leads/fixtures';

const db = new PrismaClient();
async function main() {
  await assertAiOrchestratorEphemeralDatabaseIdentity(db);
  assert.equal(process.env.FOLDER_BROWSER_CONFIRMED, '1'); assert.equal(await db.user.count(), 0);
  const password = process.env.FOLDER_BROWSER_PASSWORD!, out = process.env.FOLDER_EVIDENCE!;
  assert.ok(password?.length >= 24 && out);
  const passwordHash = await bcrypt.hash(password, 10), admin = await syntheticAuthority(db, passwordHash);
  const people = { admin, commercial: await syntheticPerson(db, 'Synthetic commercial', 'commerciale', passwordHash),
    technical: await syntheticPerson(db, 'Synthetic technical', 'consulente', passwordHash),
    technicalB: await syntheticPerson(db, 'Synthetic technical B', 'consulente', passwordHash),
    outsider: await syntheticPerson(db, 'Synthetic outsider', 'commerciale', passwordHash),
    disabled: await syntheticPerson(db, 'Synthetic disabled section', 'commerciale', passwordHash) };
  for (const [name, person] of Object.entries(people)) {
    if (!['admin', 'disabled'].includes(name)) await db.userPermissionOverride.create({ data: { userId: person.user.id, permission: 'drive_folders.read', allowed: true } });
  }
  const client = await db.client.create({ data: { displayName: 'Synthetic folder client Alpha', type: 'societa', salesOwnerId: people.commercial.user.id } });
  const empty = await db.client.create({ data: { displayName: 'Synthetic new client Beta', type: 'persona_fisica', salesOwnerId: people.commercial.user.id } });
  await db.lead.create({ data: { firstName: 'Synthetic', lastName: 'Converted', status: 'vinto', clientId: empty.id } });
  const emptyPractice = await db.technicalPractice.create({ data: { clientId: empty.id, title: 'Pratica sintetica nuova',
    practiceType: 'Sintetica', targetEntity: 'Ente sintetico', technicalOwnerId: people.technical.user.id, createdById: admin.user.id } });
  await db.$executeRaw`INSERT INTO "TechnicalAssignmentAuthority"(id,"userId",revision,enabled) VALUES('technical-assignment',${admin.user.id},1,true)`;
  await assignTechnical(db, admin, { kind: 'TechnicalPractice', targetId: emptyPractice.id }, people.technical);
  const practiceFolders = [];
  for (const [index, person] of [people.technical, people.technicalB].entries()) {
    const practice = await db.technicalPractice.create({ data: { clientId: client.id, title: 'Pratica sintetica ' + (index + 1),
      practiceType: 'Sintetica', targetEntity: 'Ente sintetico', technicalOwnerId: person.user.id, createdById: admin.user.id } });
    await assignTechnical(db, admin, { kind: 'TechnicalPractice', targetId: practice.id }, person);
    const folderId = randomUUID(), url = 'https://drive.google.com/drive/folders/synthetic_practice_' + folderId.replaceAll('-', '');
    const details = { clientId: client.id, practiceId: practice.id, title: 'Fascicolo pratica sintetica ' + (index + 1), url,
      people: [people.technical.user.id, people.technicalB.user.id], technicalContentReviewed: true, expiresAt: null };
    for (const [revision, operation] of ['SAVE_DRAFT', 'ACTIVATE'].entries()) {
      const input = { protocol: 'DRIVE_FOLDER_REFERENCE_V1', commandId: randomUUID(), folderId, expectedVersion: revision, operation, details };
      const preview = await previewDriveFolder(db, admin.session, input);
      await confirmDriveFolder(db, admin.session, input, preview.digest, leadProof(admin));
    }
    const uploadFolderId = randomUUID(), uploadUrl = url + '_uploads', uploadTitle = 'Caricamenti tecnici ' + (index + 1);
    for (const [revision, operation] of ['SAVE_DRAFT', 'ACTIVATE'].entries()) {
      const input = { protocol: 'DRIVE_FOLDER_REFERENCE_V1', commandId: randomUUID(), folderId: uploadFolderId, expectedVersion: revision, operation,
        details: { ...details, purpose: 'UPLOAD', url: uploadUrl, title: uploadTitle } };
      const preview = await previewDriveFolder(db, admin.session, input);
      await confirmDriveFolder(db, admin.session, input, preview.digest, leadProof(admin));
    }
    practiceFolders.push({ practiceId: practice.id, folderId, url, title: details.title, uploadFolderId, uploadUrl, uploadTitle });
  }
  await db.$transaction(async tx => { for (const person of Object.values(people)) await revokeAllInternalSessions(tx, person.user.id, 'INTERNAL_GLOBAL', admin.user.id); });
  await assertRegistryActivationReady(db);
  await mkdir(out, { recursive: true });
  await writeFile(path.join(out, 'fixture.json'), JSON.stringify({ synthetic: true, clientId: client.id, emptyClientId: empty.id, emptyPracticeId: emptyPractice.id, practiceFolders,
    people: Object.fromEntries(Object.entries(people).map(([name, person]) => [name, { id: person.user.id, email: person.user.email, name: person.user.name }])) }));
  console.log('FOLDER_BROWSER_READY: isolated synthetic identities, no provider or Google calls');
}
main().finally(() => db.$disconnect()).catch(error => { console.error(error); process.exitCode = 1; });
