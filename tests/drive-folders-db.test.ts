import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { PrismaClient, type RoleCode } from '@prisma/client';
import { syntheticAuthority, syntheticPerson } from './selective-sharing/fixtures';
import { assertAiOrchestratorEphemeralDatabaseIdentity } from './db/ai-orchestrator-db-test-guard';
import { createPrivilegedStepUpToken } from '../src/lib/privileged-step-up-token';
import { previewDriveFolder, confirmDriveFolder, settleDriveFolder, readDriveFolder, listDriveFolders, driveFolderSetup, assertFinancialDriveFolderInTransaction } from '../src/lib/drive-folder-library';
import { driveFolderModel, drivePracticeFolderModel, drivePracticeUploadFolderModel, type DriveFolderCommand, type DriveFolderDetails } from '../src/lib/drive-folder-contract';
import { assignTechnical, revokeTechnical } from './technical-assignments/fixtures';
import { readClientSharing } from '../src/lib/selective-client-access';
import { listDriveVideos } from '../src/lib/drive-video-library';
import { revokeAllInternalSessions } from '../src/lib/internal-session-registry';

const enabled = process.env.RUN_DB_TESTS === '1' && process.env.DRIVE_FOLDER_DB_TESTS === '1';
const options = { skip: !enabled }, db = new PrismaClient();
let admin: Awaited<ReturnType<typeof syntheticPerson>>;
const key = { version: Number(process.env.PRIVILEGED_STEP_UP_KEY_VERSION), secret: process.env.PRIVILEGED_STEP_UP_SECRET! };
before(async () => { if (enabled) { await assertAiOrchestratorEphemeralDatabaseIdentity(db); admin = await syntheticAuthority(db); } });
after(async () => db.$disconnect());
const proof = () => ({ key, sessionToken: admin.token, stepUpToken: createPrivilegedStepUpToken({ key, role: 'admin', userId: admin.user.id, sessionToken: admin.token }) });
async function fixture(role: RoleCode = 'commerciale', practiceScoped = false) {
  const reader = await syntheticPerson(db, 'Synthetic folder reader', role);
  if (role !== 'admin') await db.userPermissionOverride.create({ data: { userId: reader.user.id, permission: 'drive_folders.read', allowed: true } });
  const client = await db.client.create({ data: { type: 'societa', displayName: 'Synthetic folder client ' + randomUUID() } });
  const practice = practiceScoped ? await db.technicalPractice.create({ data: { clientId: client.id, title: 'Synthetic exact practice',
    practiceType: 'synthetic', targetEntity: 'synthetic', technicalOwnerId: reader.user.id, createdById: admin.user.id } }) : null;
  const id = randomUUID(), details: DriveFolderDetails = { url: 'https://drive.google.com/drive/folders/synthetic_' + id.replaceAll('-', ''),
    title: 'Synthetic client folder', clientId: client.id, ...(practice ? { practiceId: practice.id } : {}), people: [reader.user.id], technicalContentReviewed: true, expiresAt: null };
  const input: DriveFolderCommand = { protocol: 'DRIVE_FOLDER_REFERENCE_V1', commandId: randomUUID(), folderId: id, expectedVersion: 0, operation: 'SAVE_DRAFT', details };
  const preview = await previewDriveFolder(db, admin.session, input);
  await confirmDriveFolder(db, admin.session, input, preview.digest, proof());
  return { reader, client, practice, id, details, input, token: preview.digest };
}
async function transition(f: Awaited<ReturnType<typeof fixture>>, operation: DriveFolderCommand['operation'], changes: Partial<DriveFolderDetails> = {}) {
  const setup = await driveFolderSetup(db, admin.session, f.id);
  const base = { protocol: 'DRIVE_FOLDER_REFERENCE_V1' as const, commandId: randomUUID(), folderId: f.id, expectedVersion: setup.current!.revision };
  const input: DriveFolderCommand = operation === 'DISABLE' ? { ...base, operation } : { ...base, operation, details: { ...setup.current!.details, ...changes } };
  const preview = await previewDriveFolder(db, admin.session, input);
  await confirmDriveFolder(db, admin.session, input, preview.digest, proof());
  return { input, preview };
}

test('folder draft persists in its own journal, creates no documents/videos and stays private', options, async () => {
  const before = await Promise.all([db.document.count(), db.documentVersion.count(), db.videoEntry.count(), db.videoAsset.count(), db.adminRecordRevision.count({ where: { model: 'DriveVideoReference' } })]);
  const f = await fixture();
  assert.equal((await driveFolderSetup(db, admin.session, f.id)).current!.state, 'DRAFT');
  assert.equal((await listDriveFolders(db, f.reader.session)).some(row => row.id === f.id), false);
  await assert.rejects(readDriveFolder(db, f.reader.session, f.id));
  assert.deepEqual(await Promise.all([db.document.count(), db.documentVersion.count(), db.videoEntry.count(), db.videoAsset.count(), db.adminRecordRevision.count({ where: { model: 'DriveVideoReference' } })]), before);
});
test('list, search, direct read and client box use exactly the same authorized reference', options, async () => {
  const f = await fixture(); await transition(f, 'ACTIVATE');
  const direct = await readDriveFolder(db, f.reader.session, f.id);
  const personal = (await listDriveFolders(db, f.reader.session, { query: f.client.displayName })).find(row => row.id === f.id)!;
  const box = await listDriveFolders(db, f.reader.session, { clientId: f.client.id });
  assert.equal(direct.url, f.details.url); assert.equal(personal.id, direct.id); assert.equal(box.length, 1);
  assert.equal(box[0].version, direct.version); assert.equal(box[0].url, personal.url);
  assert.equal((await listDriveFolders(db, f.reader.session, { clientId: 'another-client' })).length, 0);
  assert.equal((await listDriveFolders(db, f.reader.session, { query: 'absent-search-value' })).length, 0);
});
test('section alone and record responsibility never add a folder; folder never adds client or video rights', options, async () => {
  const f = await fixture(), other = await syntheticPerson(db, 'Synthetic outside reader', 'commerciale');
  await db.userPermissionOverride.create({ data: { userId: other.user.id, permission: 'drive_folders.read', allowed: true } });
  await db.client.update({ where: { id: f.client.id }, data: { salesOwnerId: other.user.id } });
  await transition(f, 'ACTIVATE');
  assert.equal((await listDriveFolders(db, other.session, { query: f.client.displayName })).length, 0);
  await assert.rejects(readDriveFolder(db, other.session, f.id));
  await assert.rejects(readClientSharing(db, f.reader.session, f.client.id));
  assert.equal((await listDriveVideos(db, f.reader.session)).length, 0);
  await assert.rejects(readDriveFolder(db, { ...f.reader.session, role: 'admin' }, f.id, true));
  await assert.rejects(driveFolderSetup(db, f.reader.session, f.id));
});
test('all eight roles need named selection; only current Admin manages', options, async () => {
  const f = await fixture(), people = [];
  for (const role of ['admin', 'commerciale', 'consulente', 'backoffice', 'direzione', 'amministrazione', 'revisore', 'collaboratore_limitato'] as const) {
    const user = await syntheticPerson(db, 'Synthetic folder ' + role, role);
    if (role !== 'admin') await db.userPermissionOverride.create({ data: { userId: user.user.id, permission: 'drive_folders.read', allowed: true } });
    people.push(user);
  }
  await transition(f, 'ACTIVATE', { people: people.map(p => p.user.id) });
  for (const person of people) {
    assert.equal((await readDriveFolder(db, person.session, f.id)).id, f.id);
    if (person.user.role !== 'admin') {
      await db.userPermissionOverride.create({ data: { userId: person.user.id, permission: 'drive_folders.manage', allowed: true } });
      await assert.rejects(driveFolderSetup(db, person.session, f.id));
    }
  }
  await assert.rejects(readDriveFolder(db, admin.session, f.id));
  await transition(f, 'ACTIVATE', { people: [f.reader.user.id] });
  for (const person of people) await assert.rejects(readDriveFolder(db, person.session, f.id));
});
test('technical profiles and technical membership require explicit content review without broad overrides', options, async () => {
  for (const role of ['consulente', 'backoffice', 'direzione', 'commerciale'] as const) {
    const f = await fixture(role);
    if (role === 'direzione' || role === 'commerciale') await db.userPermissionOverride.create({ data: { userId: f.reader.user.id, permission: 'technical.write', allowed: true } });
    await assert.rejects(transition(f, 'ACTIVATE', { technicalContentReviewed: false }), /CONTENT_REVIEW_REQUIRED/);
    await transition(f, 'ACTIVATE'); assert.equal((await readDriveFolder(db, f.reader.session, f.id)).id, f.id);
  }
});
test('disable revokes list, client box and direct read; reactivation uses the same ID and fresh audience', options, async () => {
  const f = await fixture(); await transition(f, 'ACTIVATE'); await transition(f, 'DISABLE');
  await assert.rejects(readDriveFolder(db, f.reader.session, f.id));
  assert.equal((await listDriveFolders(db, f.reader.session, { clientId: f.client.id })).length, 0);
  assert.equal((await driveFolderSetup(db, admin.session, f.id)).current!.state, 'DISABLED');
  await transition(f, 'ACTIVATE'); assert.equal((await readDriveFolder(db, f.reader.session, f.id)).id, f.id);
  assert.equal(await db.adminRecordRevision.count({ where: { model: driveFolderModel, recordId: f.id, operation: 'CREATE' } }), 1);
});
test('expiry denies both list and direct metadata; an expired activation cannot be confirmed', options, async () => {
  const f = await fixture(); await transition(f, 'ACTIVATE', { expiresAt: new Date(Date.now() + 1800).toISOString() });
  assert.equal((await readDriveFolder(db, f.reader.session, f.id)).id, f.id);
  await new Promise(resolve => setTimeout(resolve, 1850));
  await assert.rejects(readDriveFolder(db, f.reader.session, f.id));
  assert.equal((await listDriveFolders(db, f.reader.session)).some(row => row.id === f.id), false);
  await assert.rejects(transition(f, 'ACTIVATE', { expiresAt: new Date(Date.now() - 1000).toISOString() }));
});
test('global account denial is effective immediately and reenabling never resurrects the old generation', options, async () => {
  const f = await fixture(); await transition(f, 'ACTIVATE');
  await db.userPermissionOverride.updateMany({ where: { userId: f.reader.user.id, permission: 'drive_folders.read' }, data: { allowed: false } });
  await assert.rejects(readDriveFolder(db, f.reader.session, f.id));
  await assert.rejects(listDriveFolders(db, f.reader.session));
  await db.userPermissionOverride.updateMany({ where: { userId: f.reader.user.id, permission: 'drive_folders.read' }, data: { allowed: true } });
  await assert.rejects(readDriveFolder(db, f.reader.session, f.id));
  await transition(f, 'ACTIVATE'); assert.equal((await readDriveFolder(db, f.reader.session, f.id)).id, f.id);
});
test('current session registry and account state prevail over a stale role assertion', options, async () => {
  const f = await fixture(); await transition(f, 'ACTIVATE');
  await db.$transaction(tx => revokeAllInternalSessions(tx, f.reader.user.id, 'INTERNAL_GLOBAL', admin.user.id));
  await assert.rejects(readDriveFolder(db, f.reader.session, f.id));
  const f2 = await fixture(); await transition(f2, 'ACTIVATE');
  await db.user.update({ where: { id: f2.reader.user.id }, data: { active: false } });
  await assert.rejects(readDriveFolder(db, f2.reader.session, f2.id));
});
test('client deletion/restore or responsibility change cannot revive the old client binding', options, async () => {
  const f = await fixture(); await transition(f, 'ACTIVATE');
  await db.client.update({ where: { id: f.client.id }, data: { deletedAt: new Date() } });
  await assert.rejects(readDriveFolder(db, f.reader.session, f.id));
  await transition(f, 'DISABLE');
  await db.client.update({ where: { id: f.client.id }, data: { deletedAt: null } });
  await transition(f, 'ACTIVATE');
  await db.client.update({ where: { id: f.client.id }, data: { salesOwnerId: f.reader.user.id } });
  await assert.rejects(readDriveFolder(db, f.reader.session, f.id));
  await transition(f, 'ACTIVATE'); assert.equal((await readDriveFolder(db, f.reader.session, f.id)).id, f.id);
});
test('a new or converted client starts with no references and no grants', options, async () => {
  const f = await fixture(), other = await db.client.create({ data: { type: 'persona_fisica', displayName: 'Synthetic newly converted client' } });
  await db.lead.create({ data: { firstName: 'Synthetic', lastName: 'Converted', status: 'vinto', clientId: other.id } });
  assert.deepEqual(await listDriveFolders(db, admin.session, { clientId: other.id, manage: true }), []);
  assert.deepEqual(await listDriveFolders(db, f.reader.session, { clientId: other.id }), []);
});
test('replacing a URL or client requires private draft; the old audience never silently follows it', options, async () => {
  const f = await fixture(); await transition(f, 'ACTIVATE');
  const client = await db.client.create({ data: { type: 'societa', displayName: 'Synthetic other company' } });
  const url = f.details.url + '_replacement';
  await assert.rejects(transition(f, 'ACTIVATE', { url }));
  await assert.rejects(transition(f, 'ACTIVATE', { clientId: client.id }));
  await transition(f, 'SAVE_DRAFT', { url, clientId: client.id });
  await assert.rejects(readDriveFolder(db, f.reader.session, f.id));
  await transition(f, 'ACTIVATE');
  assert.equal((await readDriveFolder(db, f.reader.session, f.id)).url, url);
  assert.equal((await listDriveFolders(db, f.reader.session, { clientId: f.client.id })).length, 0);
  assert.equal((await listDriveFolders(db, f.reader.session, { clientId: client.id }))[0].id, f.id);
});
test('duplicate canonical folder is rejected even under a different account hint, key or disabled reference', options, async () => {
  const f = await fixture(); await transition(f, 'DISABLE');
  const input = { ...f.input, commandId: randomUUID(), folderId: randomUUID(), details: { ...f.details,
    url: f.details.url.replace('/drive/folders/', '/drive/u/2/folders/') + '?resourcekey=synthetic_key_123456' } };
  await assert.rejects(previewDriveFolder(db, admin.session, input), /DUPLICATE/);
});
test('exact retry and lost response settlement persist a single revision and matching immutable audit', options, async () => {
  const f = await fixture();
  assert.equal((await confirmDriveFolder(db, admin.session, f.input, f.token, proof())).confirmed, true);
  assert.equal((await settleDriveFolder(db, admin.session, f.input, f.token)).confirmed, true);
  assert.equal(await db.adminRecordRevision.count({ where: { model: driveFolderModel, recordId: f.id } }), 1);
  assert.equal(await db.auditLog.count({ where: { id: 'admin-record:' + f.input.commandId } }), 1);
  await assert.rejects(db.adminRecordRevision.delete({ where: { commandId: f.input.commandId } }));
  await assert.rejects(confirmDriveFolder(db, admin.session, { ...f.input, folderId: randomUUID() }, f.token, proof()));
});
test('settlement of absent command closes it atomically and rejects a late mutation', options, async () => {
  const f = await fixture();
  const input: DriveFolderCommand = { protocol: 'DRIVE_FOLDER_REFERENCE_V1', folderId: f.id, commandId: randomUUID(), expectedVersion: 1, operation: 'DISABLE' };
  const preview = await previewDriveFolder(db, admin.session, input);
  assert.equal((await settleDriveFolder(db, admin.session, input, preview.digest)).closed, true);
  await assert.rejects(confirmDriveFolder(db, admin.session, input, preview.digest, proof()), /CLOSED/);
  assert.equal((await driveFolderSetup(db, admin.session, f.id)).current!.revision, 1);
});
test('30-minute proof expiration preserves draft and old decision cannot act after recipient changes', options, async () => {
  const f = await fixture();
  const input: DriveFolderCommand = { protocol: 'DRIVE_FOLDER_REFERENCE_V1', folderId: f.id, commandId: randomUUID(), expectedVersion: 1, operation: 'ACTIVATE', details: f.details };
  const preview = await previewDriveFolder(db, admin.session, input);
  const oldProof = { ...proof(), stepUpToken: createPrivilegedStepUpToken({ key, role: 'admin', userId: admin.user.id,
    sessionToken: admin.token, nowSeconds: Math.floor(Date.now() / 1000) - 1801 }) };
  await assert.rejects(confirmDriveFolder(db, admin.session, input, preview.digest, oldProof));
  assert.equal((await driveFolderSetup(db, admin.session, f.id)).current!.revision, 1);
  await db.user.update({ where: { id: f.reader.user.id }, data: { name: 'Synthetic renamed recipient' } });
  await assert.rejects(confirmDriveFolder(db, admin.session, input, preview.digest, proof()));
  assert.equal((await settleDriveFolder(db, admin.session, input, preview.digest)).closed, true);
  await transition(f, 'ACTIVATE'); assert.equal((await readDriveFolder(db, f.reader.session, f.id)).id, f.id);
});
test('missing paired audit rolls back the whole reference mutation', options, async () => {
  const f = await fixture();
  const input: DriveFolderCommand = { protocol: 'DRIVE_FOLDER_REFERENCE_V1', folderId: f.id, commandId: randomUUID(), expectedVersion: 1, operation: 'ACTIVATE', details: f.details };
  const preview = await previewDriveFolder(db, admin.session, input);
  await db.$executeRawUnsafe(`CREATE FUNCTION folder_test_audit_fault() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
    IF NEW."entityType"='DriveFolderReference' THEN RAISE EXCEPTION 'SYNTHETIC_FOLDER_AUDIT_FAILURE'; END IF; RETURN NEW; END $$`);
  await db.$executeRawUnsafe('CREATE TRIGGER folder_test_audit_fault BEFORE INSERT ON "AuditLog" FOR EACH ROW EXECUTE FUNCTION folder_test_audit_fault()');
  try {
    await assert.rejects(confirmDriveFolder(db, admin.session, input, preview.digest, proof()));
    assert.equal(await db.adminRecordRevision.count({ where: { commandId: input.commandId } }), 0);
    await assert.rejects(readDriveFolder(db, f.reader.session, f.id));
  } finally { await db.$executeRawUnsafe('DROP TRIGGER folder_test_audit_fault ON "AuditLog"'); await db.$executeRawUnsafe('DROP FUNCTION folder_test_audit_fault()'); }
});
test('concurrent activations from the same version produce only one committed transition', options, async () => {
  const f = await fixture(), base = { protocol: 'DRIVE_FOLDER_REFERENCE_V1' as const, folderId: f.id, expectedVersion: 1, operation: 'ACTIVATE' as const, details: f.details };
  const first = { ...base, commandId: randomUUID() }, second = { ...base, commandId: randomUUID() };
  const previews = await Promise.all([previewDriveFolder(db, admin.session, first), previewDriveFolder(db, admin.session, second)]);
  const results = await Promise.allSettled([confirmDriveFolder(db, admin.session, first, previews[0].digest, proof()), confirmDriveFolder(db, admin.session, second, previews[1].digest, proof())]);
  assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
  assert.equal((await driveFolderSetup(db, admin.session, f.id)).current!.revision, 2);
});

test('exact practice binding isolates two practices of one client even with the same named audience', options, async () => {
  const f = await fixture('consulente', true), other = await syntheticPerson(db, 'Synthetic second technician', 'backoffice');
  await db.userPermissionOverride.create({ data: { userId: other.user.id, permission: 'drive_folders.read', allowed: true } });
  const sibling = await db.technicalPractice.create({ data: { clientId: f.client.id, title: f.practice!.title,
    practiceType: 'synthetic', targetEntity: 'synthetic', technicalOwnerId: other.user.id, createdById: admin.user.id } });
  await transition(f, 'ACTIVATE', { people: [f.reader.user.id, other.user.id] });
  const context = { kind: 'PRACTICE' as const, id: f.practice!.id };
  assert.equal((await readDriveFolder(db, f.reader.session, f.id, false, context)).practiceId, f.practice!.id);
  await assert.rejects(readDriveFolder(db, other.session, f.id));
  await assert.rejects(readDriveFolder(db, f.reader.session, f.id, false, { ...context, id: sibling.id }));
  assert.equal((await listDriveFolders(db, other.session, { query: f.details.title })).some(row => row.id === f.id), false);
  assert.deepEqual(await listDriveFolders(db, other.session, { context: { ...context, id: sibling.id } }), []);
  assert.equal((await listDriveFolders(db, admin.session, { manage: true, context })).length, 1);
});

test('contextual client open requires current client permission; Admin can open the active verified association', options, async () => {
  const f = await fixture('consulente', true); await transition(f, 'ACTIVATE');
  const context = { kind: 'CLIENT' as const, id: f.client.id };
  await assert.rejects(readDriveFolder(db, f.reader.session, f.id, false, context));
  assert.equal((await readDriveFolder(db, admin.session, f.id, true, context)).id, f.id);
  await assert.rejects(readDriveFolder(db, { ...f.reader.session, role: 'admin' }, f.id, true, context));
  await transition(f, 'DISABLE');
  await assert.rejects(readDriveFolder(db, admin.session, f.id, true, context));
});

test('practice reassignment and return never resurrect the old context; confirmation rebinds explicitly', options, async () => {
  const f = await fixture('consulente', true), other = await syntheticPerson(db, 'Synthetic reassignment', 'backoffice');
  await transition(f, 'ACTIVATE');
  await db.technicalPractice.update({ where: { id: f.practice!.id }, data: { technicalOwnerId: other.user.id } });
  await assert.rejects(readDriveFolder(db, f.reader.session, f.id));
  await db.technicalPractice.update({ where: { id: f.practice!.id }, data: { technicalOwnerId: f.reader.user.id } });
  await assert.rejects(readDriveFolder(db, f.reader.session, f.id));
  assert.equal((await listDriveFolders(db, admin.session, { manage: true, context: { kind: 'PRACTICE', id: f.practice!.id } }))[0].practiceCurrent, false);
  await transition(f, 'ACTIVATE');
  assert.equal((await readDriveFolder(db, f.reader.session, f.id)).id, f.id);
});

test('scoped journals preserve legacy hashes and are invisible to the pre-feature reader on rollback', options, async () => {
  const legacy = await fixture(), before = await db.adminRecordRevision.findMany({ where: { model: driveFolderModel } });
  const f = await fixture('consulente', true); await transition(f, 'ACTIVATE');
  assert.deepEqual(await db.adminRecordRevision.findMany({ where: { model: driveFolderModel } }), before);
  assert.equal(await db.adminRecordRevision.count({ where: { model: driveFolderModel, recordId: f.id } }), 0);
  assert.equal(await db.adminRecordRevision.count({ where: { model: drivePracticeFolderModel, recordId: f.id } }), 2);
  await assert.rejects(transition(legacy, 'SAVE_DRAFT', { practiceId: f.practice!.id }));
  await assert.rejects(transition(f, 'SAVE_DRAFT', { practiceId: undefined }));
  assert.equal((await settleDriveFolder(db, admin.session, f.input, f.token)).confirmed, true);
  assert.equal((await confirmDriveFolder(db, admin.session, f.input, f.token, proof())).confirmed, true);
});

test('mismatched client and changing practice need explicit draft and cannot pass an old preview', options, async () => {
  const f = await fixture('consulente', true), other = await fixture('consulente', true);
  await assert.rejects(transition(f, 'SAVE_DRAFT', { practiceId: other.practice!.id }));
  const input: DriveFolderCommand = { ...f.input, commandId: randomUUID(), expectedVersion: 1, operation: 'ACTIVATE', details: f.details };
  const p = await previewDriveFolder(db, admin.session, input);
  await db.technicalPractice.update({ where: { id: f.practice!.id }, data: { technicalOwnerId: null } });
  await assert.rejects(confirmDriveFolder(db, admin.session, input, p.digest, proof()));
  await db.technicalPractice.update({ where: { id: f.practice!.id }, data: { deletedAt: new Date() } });
  await transition(f, 'DISABLE');
  await assert.rejects(transition(f, 'ACTIVATE'));
});

test('named technical recipients require confidentiality review on a scoped folder too', options, async () => {
  const f = await fixture('consulente', true);
  await assert.rejects(transition(f, 'ACTIVATE', { technicalContentReviewed: false }), /CONTENT_REVIEW_REQUIRED/);
  await transition(f, 'ACTIVATE');
  await db.user.update({ where: { id: f.reader.user.id }, data: { active: false } });
  await assert.rejects(readDriveFolder(db, f.reader.session, f.id));
});

test('personal technical assignments admit two recipients independently and revocation closes direct and contextual access', options, async () => {
  await db.$executeRaw`INSERT INTO "TechnicalAssignmentAuthority"(id,"userId",revision,enabled) VALUES('technical-assignment',${admin.user.id},1,true)`;
  const f = await fixture('consulente', true), other = await syntheticPerson(db, 'Synthetic personal technician B', 'consulente');
  await db.userPermissionOverride.create({ data: { userId: other.user.id, permission: 'drive_folders.read', allowed: true } });
  const target = { kind: 'TechnicalPractice' as const, targetId: f.practice!.id }, context = { kind: 'PRACTICE' as const, id: f.practice!.id };
  await assignTechnical(db, admin, target, f.reader);
  await assignTechnical(db, admin, target, other);
  await transition(f, 'ACTIVATE', { people: [f.reader.user.id, other.user.id] });
  for (const person of [f.reader, other]) {
    assert.equal((await readDriveFolder(db, person.session, f.id, false, context)).id, f.id);
    assert.equal((await listDriveFolders(db, person.session, { context }))[0].id, f.id);
  }
  await revokeTechnical(db, admin, target, f.reader);
  await assert.rejects(readDriveFolder(db, f.reader.session, f.id));
  assert.deepEqual(await listDriveFolders(db, f.reader.session, { context }), []);
  assert.equal((await readDriveFolder(db, other.session, f.id)).id, f.id);
  await assert.rejects(readDriveFolder(db, other.session, f.id, false, { kind: 'CLIENT', id: f.client.id }));
});

test('personal assignment expiry closes an otherwise active folder without changing the Drive grant', options, async () => {
  const f = await fixture('consulente', true), target = { kind: 'TechnicalPractice' as const, targetId: f.practice!.id };
  // Give the activation and positive admission time to finish on a loaded host.
  // Then wait for the signed expiry itself, preserving a real before/after check.
  const expiresAt = new Date(Date.now() + 30000);
  await assignTechnical(db, admin, target, f.reader, { expiresAt: expiresAt.toISOString() });
  await transition(f, 'ACTIVATE');
  assert.equal((await readDriveFolder(db, f.reader.session, f.id)).id, f.id);
  await new Promise(resolve => setTimeout(resolve, Math.max(0, expiresAt.getTime() - Date.now()) + 100));
  await assert.rejects(readDriveFolder(db, f.reader.session, f.id));
  assert.equal((await driveFolderSetup(db, admin.session, f.id)).current!.state, 'ACTIVE');
});

test('one practice has one active canonical folder; concurrent replacements cannot introduce ambiguity', options, async () => {
  const f = await fixture('consulente', true); await transition(f, 'ACTIVATE');
  const alternate = { ...f.input, commandId: randomUUID(), folderId: randomUUID(), expectedVersion: 0,
    details: { ...f.details, url: f.details.url + '_alternate' } };
  const p = await previewDriveFolder(db, admin.session, alternate);
  await confirmDriveFolder(db, admin.session, alternate, p.digest, proof());
  const activation = { ...alternate, commandId: randomUUID(), expectedVersion: 1, operation: 'ACTIVATE' as const };
  await assert.rejects(previewDriveFolder(db, admin.session, activation), /PRACTICE_ALREADY_LINKED/);
  await transition(f, 'DISABLE');
  const p2 = await previewDriveFolder(db, admin.session, activation);
  const restore = { ...f.input, commandId: randomUUID(), expectedVersion: 3, operation: 'ACTIVATE' as const };
  const p3 = await previewDriveFolder(db, admin.session, restore);
  const results = await Promise.allSettled([confirmDriveFolder(db, admin.session, activation, p2.digest, proof()),
    confirmDriveFolder(db, admin.session, restore, p3.digest, proof())]);
  assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
  const rows = await listDriveFolders(db, f.reader.session, { context: { kind: 'PRACTICE', id: f.practice!.id } });
  assert.equal(rows.length, 1);
  const loser = rows[0].id === alternate.folderId ? restore : activation;
  await assert.rejects(previewDriveFolder(db, admin.session, { ...loser, commandId: randomUUID() }), /PRACTICE_ALREADY_LINKED/);
});

test('a verified client folder can be explicitly linked to its exact practice without altering the client reference', options, async () => {
  const f = await fixture('consulente'); await transition(f, 'ACTIVATE');
  const previous = await db.adminRecordRevision.findMany({ where: { recordId: f.id } });
  const practice = await db.technicalPractice.create({ data: { clientId: f.client.id, title: 'Synthetic linked practice',
    practiceType: 'synthetic', targetEntity: 'synthetic', technicalOwnerId: f.reader.user.id, createdById: admin.user.id } });
  const input = { ...f.input, commandId: randomUUID(), folderId: randomUUID(), expectedVersion: 0,
    details: { ...f.details, practiceId: practice.id } };
  const preview = await previewDriveFolder(db, admin.session, input);
  await confirmDriveFolder(db, admin.session, input, preview.digest, proof());
  const activation = { ...input, commandId: randomUUID(), expectedVersion: 1, operation: 'ACTIVATE' as const };
  const p = await previewDriveFolder(db, admin.session, activation);
  await confirmDriveFolder(db, admin.session, activation, p.digest, proof());
  const context = { kind: 'PRACTICE' as const, id: practice.id };
  assert.equal((await readDriveFolder(db, admin.session, input.folderId, true, context)).url, f.details.url);
  assert.deepEqual(await db.adminRecordRevision.findMany({ where: { recordId: f.id } }), previous);
  const another = await db.technicalPractice.create({ data: { clientId: f.client.id, title: 'Synthetic different practice',
    practiceType: 'synthetic', targetEntity: 'synthetic', createdById: admin.user.id } });
  await assert.rejects(previewDriveFolder(db, admin.session, { ...input, commandId: randomUUID(), folderId: randomUUID(),
    details: { ...input.details, practiceId: another.id } }), /DUPLICATE/);
});

async function uploadFixture(f: Awaited<ReturnType<typeof fixture>>, suffix = '_uploads') {
  const input = { ...f.input, commandId: randomUUID(), folderId: randomUUID(), expectedVersion: 0,
    details: { ...f.details, url: f.details.url + suffix, purpose: 'UPLOAD' as const } };
  const preview = await previewDriveFolder(db, admin.session, input);
  await confirmDriveFolder(db, admin.session, input, preview.digest, proof());
  return { ...f, id: input.folderId, input, details: input.details, token: preview.digest };
}

for (const technicalOnPractice of [true, false]) {
  test(`financial archive admission checks the same physical folder with technical audience on ${technicalOnPractice ? 'practice' : 'client'}`, options, async () => {
    const f = await fixture(technicalOnPractice ? 'commerciale' : 'consulente'); await transition(f, 'ACTIVATE');
    const counterpart = await syntheticPerson(db, 'Synthetic counterpart folder reader', technicalOnPractice ? 'consulente' : 'commerciale');
    await db.userPermissionOverride.create({ data: { userId: counterpart.user.id, permission: 'drive_folders.read', allowed: true } });
    const practice = await db.technicalPractice.create({ data: { clientId: f.client.id, title: 'Synthetic shared dossier',
      practiceType: 'synthetic', targetEntity: 'synthetic', technicalOwnerId: technicalOnPractice ? counterpart.user.id : f.reader.user.id, createdById: admin.user.id } });
    const input = { ...f.input, commandId: randomUUID(), folderId: randomUUID(), expectedVersion: 0,
      details: { ...f.details, practiceId: practice.id, people: [counterpart.user.id],
        url: f.details.url.replace('/drive/folders/', '/drive/u/2/folders/') + '?resourcekey=synthetic_alias_key' } };
    const preview = await previewDriveFolder(db, admin.session, input);
    await confirmDriveFolder(db, admin.session, input, preview.digest, proof());
    const alias = { ...f, id: input.folderId, input, details: input.details, token: preview.digest };
    await transition(alias, 'ACTIVATE');
    const technical = technicalOnPractice ? counterpart : f.reader;
    assert.equal((await readDriveFolder(db, technical.session, technicalOnPractice ? alias.id : f.id)).id, technicalOnPractice ? alias.id : f.id);
    const financialId = technicalOnPractice ? f.id : alias.id;
    const check = () => db.$transaction(tx => assertFinancialDriveFolderInTransaction(tx, financialId));
    await assert.rejects(check, /DENIED/);
    // A separate physical folder remains usable. With both aliases selected
    // only for nontechnical users the same folder also remains usable.
    const unrelated = await fixture(); await transition(unrelated, 'ACTIVATE');
    await db.$transaction(tx => assertFinancialDriveFolderInTransaction(tx, unrelated.id));
    await transition(technicalOnPractice ? alias : f, 'ACTIVATE', { people: [admin.user.id] });
    await check();
  });
}

test('financial archive transaction serializes a concurrent technical audience change on its alias', options, async () => {
  const f = await fixture(); await transition(f, 'ACTIVATE');
  const technical = await syntheticPerson(db, 'Synthetic concurrent alias technician', 'consulente');
  await db.userPermissionOverride.create({ data: { userId: technical.user.id, permission: 'drive_folders.read', allowed: true } });
  const practice = await db.technicalPractice.create({ data: { clientId: f.client.id, title: 'Synthetic concurrent alias',
    practiceType: 'synthetic', targetEntity: 'synthetic', technicalOwnerId: technical.user.id, createdById: admin.user.id } });
  const input = { ...f.input, commandId: randomUUID(), folderId: randomUUID(), expectedVersion: 0,
    details: { ...f.details, practiceId: practice.id } };
  const draft = await previewDriveFolder(db, admin.session, input);
  await confirmDriveFolder(db, admin.session, input, draft.digest, proof());
  await transition({ ...f, id: input.folderId, input, details: input.details }, 'ACTIVATE');
  const change = { ...input, commandId: randomUUID(), expectedVersion: 2, operation: 'ACTIVATE' as const,
    details: { ...input.details, people: [technical.user.id] } };
  const preview = await previewDriveFolder(db, admin.session, change);
  let release!: () => void, entered!: () => void;
  let financialPid = 0;
  const hold = new Promise<void>(resolve => { release = resolve; });
  const ready = new Promise<void>(resolve => { entered = resolve; });
  const admission = db.$transaction(async tx => {
    financialPid = (await tx.$queryRaw<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`)[0].pid;
    await assertFinancialDriveFolderInTransaction(tx, f.id); entered(); await hold;
  }, { timeout: 30000 });
  await Promise.race([ready, admission]);
  let settled = false;
  const confirmation = confirmDriveFolder(db, admin.session, change, preview.digest, proof())
    .then(value => { settled = true; return { value }; }, error => { settled = true; return { error }; });
  try {
    const deadline = Date.now() + 5000;
    let blocked = false;
    do {
      blocked = (await db.$queryRaw<{ blocked: boolean }[]>`
        SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE datname=current_database()
          AND ${financialPid} = ANY(pg_blocking_pids(pid))) AS blocked`)[0].blocked;
      if (!blocked) await new Promise(resolve => setTimeout(resolve, 25));
    } while (!blocked && !settled && Date.now() < deadline);
    assert.equal(blocked, true, 'PostgreSQL must attest the mutation waiting on the financial transaction');
    assert.equal(settled, false, 'Audience mutation must wait for the in-flight financial admission');
  } finally { release(); await admission; }
  const result = await confirmation;
  if ('error' in result) throw result.error;
  assert(result.value.confirmed);
  await assert.rejects(db.$transaction(tx => assertFinancialDriveFolderInTransaction(tx, f.id)), /DENIED/);
});

test('distinct upload destination uses its own journal and exact assignments; revocation never grants the dossier', options, async () => {
  const f = await fixture('consulente', true), other = await syntheticPerson(db, 'Synthetic upload technician B', 'consulente');
  await db.userPermissionOverride.create({ data: { userId: other.user.id, permission: 'drive_folders.read', allowed: true } });
  const target = { kind: 'TechnicalPractice' as const, targetId: f.practice!.id }, context = { kind: 'PRACTICE' as const, id: f.practice!.id };
  await assignTechnical(db, admin, target, f.reader); await assignTechnical(db, admin, target, other);
  await transition(f, 'ACTIVATE');
  const previous = await db.adminRecordRevision.findMany({ where: { model: { in: [driveFolderModel, drivePracticeFolderModel] } } });
  const upload = await uploadFixture(f);
  await transition(upload, 'ACTIVATE', { people: [f.reader.user.id, other.user.id] });
  for (const person of [f.reader, other]) {
    const row = await readDriveFolder(db, person.session, upload.id, false, context);
    assert.equal(row.url, upload.details.url); assert.equal(row.purpose, 'UPLOAD');
  }
  await assert.rejects(readDriveFolder(db, other.session, f.id));
  assert.equal((await listDriveFolders(db, f.reader.session, { context })).length, 2);
  await revokeTechnical(db, admin, target, f.reader);
  await assert.rejects(readDriveFolder(db, f.reader.session, upload.id));
  assert.equal((await readDriveFolder(db, other.session, upload.id)).id, upload.id);
  await transition(upload, 'DISABLE'); await assert.rejects(readDriveFolder(db, other.session, upload.id));
  assert.equal((await readDriveFolder(db, admin.session, f.id, true, context)).url, f.details.url);
  // The PR273 reader selects only the two old models. No legacy row or hash changes.
  assert.deepEqual(await db.adminRecordRevision.findMany({ where: { model: { in: [driveFolderModel, drivePracticeFolderModel] } } }), previous);
  assert.equal(await db.adminRecordRevision.count({ where: { model: drivePracticeUploadFolderModel, recordId: upload.id } }), 3);
  assert.equal((await settleDriveFolder(db, admin.session, upload.input, upload.token)).confirmed, true);
});

test('upload purpose cannot be smuggled onto a client or existing dossier and never reuses a foreign folder', options, async () => {
  const client = await fixture(), f = await fixture('consulente', true), foreign = await fixture('consulente', true);
  await assert.rejects(transition(client, 'SAVE_DRAFT', { purpose: 'UPLOAD' }));
  await assert.rejects(transition(f, 'SAVE_DRAFT', { purpose: 'UPLOAD' }));
  const upload = await uploadFixture(f);
  await assert.rejects(transition(upload, 'SAVE_DRAFT', { purpose: undefined }));
  await assert.rejects(transition(upload, 'SAVE_DRAFT', { url: foreign.details.url }), /DUPLICATE/);
  await assert.rejects(transition(upload, 'SAVE_DRAFT', { url: f.details.url }), /DUPLICATE/);
  await transition(upload, 'ACTIVATE');
  await assert.rejects(readDriveFolder(db, admin.session, upload.id, true, { kind: 'PRACTICE', id: foreign.practice!.id }));
  await db.user.update({ where: { id: f.reader.user.id }, data: { active: false } });
  await assert.rejects(readDriveFolder(db, f.reader.session, upload.id));
});

test('concurrent upload activations allow one upload and one dossier per practice', options, async () => {
  const f = await fixture('consulente', true); await transition(f, 'ACTIVATE');
  const uploads = [await uploadFixture(f, '_upload_A'), await uploadFixture(f, '_upload_B')];
  const commands = uploads.map(u => ({ ...u.input, commandId: randomUUID(), expectedVersion: 1, operation: 'ACTIVATE' as const }));
  const previews = await Promise.all(commands.map(c => previewDriveFolder(db, admin.session, c)));
  const outcomes = await Promise.allSettled(commands.map((c, i) => confirmDriveFolder(db, admin.session, c, previews[i].digest, proof())));
  assert.equal(outcomes.filter(o => o.status === 'fulfilled').length, 1);
  const rows = await listDriveFolders(db, admin.session, { manage: true, context: { kind: 'PRACTICE', id: f.practice!.id } });
  assert.equal(rows.filter(r => r.state === 'ACTIVE').length, 2);
  assert.equal(rows.filter(r => r.state === 'ACTIVE' && r.purpose === 'UPLOAD').length, 1);
});
