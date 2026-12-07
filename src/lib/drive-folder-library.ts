import { Prisma, type PrismaClient } from '@prisma/client';
import { z } from 'zod';
import type { AuthSession } from './auth';
import type { UpdateCredentials } from './record-updates';
import { canonicalSha256 as hash } from './canonical-json';
import { mapSerializableConflict } from './serializable';
import { currentFolderActor, currentFolderDirectory } from './drive-folder-authority';
import { canReadFolder, folderClientAvailable, folderClientMatches, resolveFolderAudience, type FolderClient, type FolderPerson } from './drive-folder-policy';
import { loadActivePrivilegedStepUpKey } from './application-key-registry';
import { isTechnicalAccount } from './technical-confidentiality';
import { createFolderDecision, verifyFolderDecision } from './drive-folder-decision';
import { DriveFolderError, driveFolderCommand, driveFolderModel, drivePracticeFolderModel, drivePracticeUploadFolderModel, driveFolderModels, driveFolderSnapshot, parseDriveFolderLink,
  type DriveFolderCommand, type DriveFolderSnapshot } from './drive-folder-contract';
import { driveFolderContext, folderPractice, currentFolderPractice, requireFolderContext, folderMatchesContext,
  folderContextAllowed, folderAccessDenied, mayHaveAssignedFolders, type DriveFolderContext } from './drive-folder-context';
import { withTechnicalAssignmentRecipient, TechnicalAssignmentError, type TechnicalAssignmentTransaction } from './technical-assignment-transaction';

type Tx = Prisma.TransactionClient;
type Authority = Awaited<ReturnType<typeof currentFolderActor>>;
function deny(): never { throw new DriveFolderError('DENIED'); }
function stale(): never { throw new DriveFolderError('STALE'); }
async function transaction<T>(db: PrismaClient, work: (tx: Tx) => Promise<T>) {
  try { return await db.$transaction(async tx => {
    const result = await work(tx);
    await tx.$executeRawUnsafe('SET CONSTRAINTS ALL IMMEDIATE');
    return result;
  }, { isolationLevel: 'Serializable', timeout: 30000 }); } catch (error) { throw mapSerializableConflict(error); }
}
async function lock(tx: Tx, key: string, write = true) {
  await tx.$queryRawUnsafe(write ? 'SELECT pg_advisory_xact_lock(hashtextextended($1,0))::text'
    : 'SELECT pg_advisory_xact_lock_shared(hashtextextended($1,0))::text', key);
}
async function clientRow(tx: Tx, id: string) {
  await tx.$queryRaw`SELECT id FROM "Client" WHERE id=${id} FOR SHARE`;
  return tx.client.findUnique({ where: { id }, select: { id: true, displayName: true, status: true, deletedAt: true, recordUpdateEpoch: true } });
}
/** Typed references are journalled, never stored as documents or video entries.
 * Call under drive-folder-directory lock, after the native authority lock. */
async function load(tx: Tx, id: string) {
  z.string().uuid().parse(id);
  const rows = await tx.adminRecordRevision.findMany({ where: { model: { in: driveFolderModels }, recordId: id, operation: { not: 'CLOSE' } } });
  const history = rows.map(row => {
    const before = row.before === null ? null : driveFolderSnapshot.parse(row.before), after = driveFolderSnapshot.parse(row.after);
    if (row.model !== modelOf(after) || before && modelOf(before) !== row.model
      || after.details.practiceId !== after.practice?.id || before && before.details.practiceId !== before.practice?.id) deny();
    if (after.id !== id || before && before.id !== id || hash(before) !== row.beforeHash || hash(after) !== row.afterHash
      || row.operation !== (before ? 'UPDATE' : 'CREATE') || after.revision !== (before?.revision ?? 0) + 1
      || new Set(after.audience.map(person => person.id)).size !== after.audience.length
      || after.state === 'ACTIVE' && (after.publisherId !== row.actorId || !after.publisherEpoch || !after.audience.length)
      || after.state !== 'ACTIVE' && (after.publisherId !== null || after.publisherEpoch !== null || after.audience.length)) deny();
    return { commandId: row.commandId, actorId: row.actorId, createdAt: row.createdAt.toISOString(), before, after };
  }).sort((a, b) => a.after.revision - b.after.revision);
  let current: DriveFolderSnapshot | null = null;
  for (const row of history) {
    if (hash(current) !== hash(row.before)) deny();
    current = row.after;
  }
  return { current, history };
}
async function all(tx: Tx) {
  const ids = await tx.adminRecordRevision.findMany({ where: { model: { in: driveFolderModels }, operation: 'CREATE' }, select: { recordId: true }, orderBy: { recordId: 'asc' } });
  const rows: DriveFolderSnapshot[] = [];
  for (const { recordId } of ids) { const row = (await load(tx, recordId)).current; if (row) rows.push(row); }
  return rows;
}
const detailsModel = (details: DriveFolderSnapshot['details']) => details.purpose === 'UPLOAD' ? drivePracticeUploadFolderModel
  : details.practiceId ? drivePracticeFolderModel : driveFolderModel;
const modelOf = (row: DriveFolderSnapshot) => detailsModel(row.details);
async function journal(tx: Tx, auth: Authority, input: DriveFolderCommand, before: DriveFolderSnapshot | null, after: DriveFolderSnapshot | null, closing = false) {
  const operation = closing ? 'CLOSE' : before ? 'UPDATE' : 'CREATE', beforeHash = hash(before), afterHash = hash(after);
  const model = after ? modelOf(after) : before ? modelOf(before) : 'details' in input ? detailsModel(input.details) : driveFolderModel;
  const plain = (value: DriveFolderSnapshot | null) => value === null ? Prisma.JsonNull : JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue;
  await tx.adminRecordRevision.create({ data: { commandId: input.commandId, model, recordId: input.folderId,
    actorId: auth.person.id, sessionId: auth.registry.id, requestHash: hash(input), operation, beforeHash, afterHash,
    before: plain(before), after: plain(after), reason: 'Fascicoli Drive · ' + input.operation } });
  await tx.auditLog.create({ data: { id: 'admin-record:' + input.commandId, actorId: auth.person.id,
    entityType: model, entityId: input.folderId, event: closing ? 'admin_record_attempt_closed' : 'admin_record_changed',
    after: closing ? { commandId: input.commandId } : { commandId: input.commandId, action: operation, beforeHash, afterHash,
      source: 'GOOGLE_DRIVE_FOLDER_REFERENCE', transition: input.operation, revision: after!.revision, recipients: after!.audience.length } } });
}
async function proposal(tx: Tx, claimed: AuthSession, input: DriveFolderCommand, proof?: UpdateCredentials) {
  const auth = await currentFolderActor(tx, claimed, true, proof);
  await lock(tx, 'drive-folder-directory', Boolean(proof));
  const { current } = await load(tx, input.folderId);
  if ((current?.revision ?? 0) !== input.expectedVersion || !current && input.operation !== 'SAVE_DRAFT') stale();
  const details = 'details' in input ? input.details : current!.details;
  // Never reinterpret a pre-existing client grant as a practice grant, or widen
  // a practice reference back to a client grant. Create a separate reference.
  if (current && (Boolean(current.practice) !== Boolean(details.practiceId) || current.details.purpose !== details.purpose)) stale();
  // Moving a folder to another client, or replacing its URL, first withdraws it.
  if (input.operation === 'ACTIVATE' && (current?.details.url !== details.url || current.details.clientId !== details.clientId
    || current.details.practiceId !== details.practiceId)) stale();
  const client = await clientRow(tx, details.clientId);
  const practice = input.operation === 'DISABLE' ? current?.practice
    : details.practiceId ? await folderPractice(tx, details.practiceId, details.clientId) : undefined;
  if (input.operation !== 'DISABLE') {
    if (!folderClientAvailable(client)) throw new DriveFolderError('CLIENT_UNAVAILABLE');
    const folderId = parseDriveFolderLink(details.url).folderId;
    const references = await all(tx);
    // Explicitly binding the same verified client dossier to one practice is
    // allowed. It never imports recipients or replaces the client reference.
    // Cross-client reuse, two practices sharing a folder and duplicate upload
    // destinations remain denied, including dormant references.
    if (references.some(row => row.id !== input.folderId && parseDriveFolderLink(row.details.url).folderId === folderId
      && !(row.details.clientId === details.clientId && !row.details.purpose && !details.purpose
        && Boolean(row.details.practiceId) !== Boolean(details.practiceId)))) {
      throw new DriveFolderError('DUPLICATE');
    }
    if (input.operation === 'ACTIVATE' && details.practiceId && references.some(row => row.id !== input.folderId
      && row.state === 'ACTIVE' && row.practice?.id === details.practiceId && row.details.purpose === details.purpose)) throw new DriveFolderError('PRACTICE_ALREADY_LINKED');
  }
  const directory = await currentFolderDirectory(tx);
  // Disable must remain possible even when recipients or the client no longer exist.
  const selected = input.operation === 'DISABLE' ? null : resolveFolderAudience(details, directory, input.operation === 'ACTIVATE');
  const now = await auth.finish(), expiry = details.expiresAt ? new Date(details.expiresAt) : null;
  if (input.operation === 'ACTIVATE' && expiry && expiry <= now) deny();
  const digest = hash({ input, before: current, actor: auth.person.id, epoch: auth.person.epoch,
    session: auth.registry.id, directory: selected?.binding ?? null,
    client: client ? { ...client, deletedAt: client.deletedAt?.toISOString() ?? null } : null, ...(practice ? { practice } : {}) });
  return { auth, current, client, details, selected, digest, expiry, practice };
}
export async function previewDriveFolder(db: PrismaClient, claimed: AuthSession, raw: unknown) {
  const input = driveFolderCommand.parse(raw), key = await loadActivePrivilegedStepUpKey(db);
  if (!key) deny();
  return transaction(db, async tx => {
    const p = await proposal(tx, claimed, input), now = await p.auth.finish();
    return { digest: createFolderDecision(key, { actorId: p.auth.person.id, actorEpoch: p.auth.person.epoch, sessionId: p.auth.registry.id }, input, p.digest, now),
      clientName: p.client?.displayName ?? p.current!.clientName, title: p.details.title, url: p.details.url,
      practiceTitle: p.practice?.title ?? null,
      people: p.selected?.people ?? [], expiresAt: p.details.expiresAt };
  });
}
export async function confirmDriveFolder(db: PrismaClient, claimed: AuthSession, raw: unknown, token: string, proof: UpdateCredentials) {
  const input = driveFolderCommand.parse(raw);
  return transaction(db, async tx => {
    const auth = await currentFolderActor(tx, claimed, true, proof);
    await lock(tx, 'admin-record:' + input.commandId);
    const receipt = await tx.adminRecordRevision.findUnique({ where: { commandId: input.commandId } });
    if (receipt) {
      if (receipt.actorId !== auth.person.id || receipt.sessionId !== auth.registry.id || !driveFolderModels.includes(receipt.model)
        || receipt.recordId !== input.folderId || receipt.requestHash !== hash(input)) deny();
      if (receipt.operation === 'CLOSE') throw new DriveFolderError('CLOSED');
      await lock(tx, 'drive-folder-directory', false); await load(tx, input.folderId); await auth.finish();
      return { confirmed: true, closed: false };
    }
    const p = await proposal(tx, claimed, input, proof);
    const identity = { actorId: auth.person.id, actorEpoch: auth.person.epoch, sessionId: auth.registry.id };
    const now = await auth.finish(), claims = verifyFolderDecision(proof.key, identity, input, token, now);
    if (claims.decisionHash !== p.digest) stale();
    const active = input.operation === 'ACTIVATE';
    const after = driveFolderSnapshot.parse({ id: input.folderId, revision: (p.current?.revision ?? 0) + 1,
      state: active ? 'ACTIVE' : input.operation === 'DISABLE' ? 'DISABLED' : 'DRAFT', details: p.details,
      clientName: p.client?.displayName ?? p.current!.clientName, clientEpoch: p.client?.recordUpdateEpoch ?? p.current!.clientEpoch,
      ...(p.practice ? { practice: p.practice } : {}),
      audience: active ? p.selected!.audience : [], publisherId: active ? auth.person.id : null,
      publisherEpoch: active ? auth.person.epoch : null, updatedAt: now.toISOString() });
    await journal(tx, auth, input, p.current, after);
    const end = await auth.finish(); verifyFolderDecision(proof.key, identity, input, token, end);
    if (active && p.expiry && p.expiry <= end) deny();
    return { confirmed: true, closed: false };
  });
}
/** Same command ID serializes lost-response reconciliation with the mutation.
 * Absence becomes terminal CLOSE; it never authorizes a blind resend. */
export async function settleDriveFolder(db: PrismaClient, claimed: AuthSession, raw: unknown, token: string) {
  const input = driveFolderCommand.parse(raw), key = await loadActivePrivilegedStepUpKey(db);
  if (!key) deny();
  return transaction(db, async tx => {
    const auth = await currentFolderActor(tx, claimed, true);
    verifyFolderDecision(key, { actorId: auth.person.id, actorEpoch: auth.person.epoch, sessionId: auth.registry.id }, input, token, await auth.finish(), { closing: true });
    await lock(tx, 'admin-record:' + input.commandId);
    const row = await tx.adminRecordRevision.findUnique({ where: { commandId: input.commandId } });
    if (row && (row.actorId !== auth.person.id || row.sessionId !== auth.registry.id || !driveFolderModels.includes(row.model)
      || row.recordId !== input.folderId || row.requestHash !== hash(input))) deny();
    if (!row) await journal(tx, auth, input, null, null, true);
    else if (row.operation !== 'CLOSE') { await lock(tx, 'drive-folder-directory', false); await load(tx, input.folderId); }
    await auth.finish(); return { confirmed: Boolean(row && row.operation !== 'CLOSE'), closed: !row || row.operation === 'CLOSE' };
  });
}
function allowed(row: DriveFolderSnapshot, client: FolderClient | null, person: FolderPerson, directory: FolderPerson[], now: Date) {
  return canReadFolder(row, client, person, directory.find(p => p.id === row.publisherId) ?? null, now);
}
const view = (row: DriveFolderSnapshot) => ({ id: row.id, version: row.revision, state: row.state, title: row.details.title,
  clientId: row.details.clientId, clientName: row.clientName, url: row.details.url, expiresAt: row.details.expiresAt,
  practiceId: row.practice?.id ?? null, practiceTitle: row.practice?.title ?? null, purpose: row.details.purpose ?? null });
export async function readDriveFolder(db: PrismaClient, claimed: AuthSession, id: string, manage = false, context?: DriveFolderContext) {
  if (context) driveFolderContext.parse(context);
  try { return await transaction(db, tx => readDriveFolderInTransaction(tx, claimed, id, manage, context)); }
  catch (error) {
    if (manage || !folderAccessDenied(error) || !mayHaveAssignedFolders(claimed, context)) throw error;
    return withTechnicalAssignmentRecipient(db, claimed, 'TechnicalPractice',
      (tx, state) => readDriveFolderInTransaction(tx, claimed, id, false, context, state));
  }
}
/** Transactional composition retains the native folder admission and directory lock. */
export async function readDriveFolderInTransaction(tx: Tx, claimed: AuthSession, id: string, manage = false,
  context?: DriveFolderContext, assignment?: TechnicalAssignmentTransaction) {
    const auth = await currentFolderActor(tx, claimed, manage); await lock(tx, 'drive-folder-directory', false);
    const row = (await load(tx, id)).current; if (!row) deny();
    if (!folderMatchesContext(row, context)) deny();
    if (context) await requireFolderContext(tx, auth.actor, context, assignment);
    const client = await clientRow(tx, row.details.clientId), directory = await currentFolderDirectory(tx);
    // Managing a draft is a separate operation. Contextual Open is restricted
    // to the current active association, even for the Admin.
    if (context && (row.state !== 'ACTIVE' || !folderClientMatches(row, client)
      || !await currentFolderPractice(tx, row) || row.details.expiresAt && new Date(row.details.expiresAt) <= await auth.finish())) deny();
    if (!manage && !allowed(row, client, auth.person, directory, await auth.finish())) deny();
    if (!manage && !await folderContextAllowed(tx, row, auth.actor, assignment)) deny();
    const end = await auth.finish(); if (!manage && !allowed(row, client, auth.person, directory, end)) deny();
    if (assignment) await requireFolderContext(tx, auth.actor, { kind: 'PRACTICE', id: row.practice!.id }, assignment);
    return view(row);
}
/** A reviewed technical folder cannot silently acquire a financial PDF. */
export async function assertFinancialDriveFolderInTransaction(tx: Tx, id: string) {
  await lock(tx, 'drive-folder-directory', false);
  const row = (await load(tx, id)).current, directory = await currentFolderDirectory(tx);
  if (!row) deny();
  const folderId = parseDriveFolderLink(row.details.url).folderId;
  // Client and practice references keep independent audiences, but financial
  // admission concerns the shared physical destination. The directory lock
  // also serializes this check with concurrent audience/URL changes.
  const references = (await all(tx)).filter(reference => parseDriveFolderLink(reference.details.url).folderId === folderId);
  if (references.some(reference => reference.audience.some(selected => {
    const person = directory.find(candidate => candidate.id === selected.id);
    return person && isTechnicalAccount(person);
  }))) deny();
}
export async function driveFolderSetup(db: PrismaClient, claimed: AuthSession, id: string) {
  return transaction(db, async tx => {
    const auth = await currentFolderActor(tx, claimed, true); await lock(tx, 'drive-folder-directory', false);
    const loaded = await load(tx, id), directory = await currentFolderDirectory(tx);
    const clients = await tx.client.findMany({ select: { id: true, displayName: true, status: true, deletedAt: true, recordUpdateEpoch: true }, orderBy: [{ displayName: 'asc' }, { id: 'asc' }] });
    const practices = await tx.technicalPractice.findMany({ where: { deletedAt: null, status: { not: 'archiviata' } },
      select: { id: true, clientId: true, title: true }, orderBy: [{ title: 'asc' }, { id: 'asc' }] });
    await auth.finish();
    return { id, current: loaded.current, history: loaded.history.map(r => ({ commandId: r.commandId, actorId: r.actorId,
      createdAt: r.createdAt, revision: r.after.revision, state: r.after.state })),
      clients: clients.filter(folderClientAvailable).map(({ id, displayName }) => ({ id, name: displayName })),
      practices: practices.filter(p => clients.some(c => c.id === p.clientId && folderClientAvailable(c))),
      people: directory.filter(p => p.active && !p.deleted).map(({ id, name, email, role, canRead }) => ({ id, name, email, role, canRead })) };
  });
}
type ListOptions = { query?: string; manage?: boolean; clientId?: string; context?: DriveFolderContext };
async function listInTransaction(tx: Tx, claimed: AuthSession, options: ListOptions, assignment?: TechnicalAssignmentTransaction) {
  const search = z.string().max(160).parse(options.query ?? '').trim().toLocaleLowerCase('it-IT');
  if (options.clientId !== undefined) z.string().regex(/^[A-Za-z0-9_-]{1,128}$/).parse(options.clientId);
  if (options.context) driveFolderContext.parse(options.context);
    const auth = await currentFolderActor(tx, claimed, options.manage); await lock(tx, 'drive-folder-directory', false);
    if (options.context) await requireFolderContext(tx, auth.actor, options.context, assignment);
    const directory = await currentFolderDirectory(tx), candidates: { row: DriveFolderSnapshot; client: FolderClient | null }[] = [];
    for (const row of await all(tx)) {
      if (options.clientId !== undefined && row.details.clientId !== options.clientId) continue;
      if (!folderMatchesContext(row, options.context)) continue;
      const client = await clientRow(tx, row.details.clientId);
      // Filter authorization before search and before exposing any reference metadata.
      if (!options.manage && !allowed(row, client, auth.person, directory, await auth.finish())) continue;
      if (!options.manage && !await folderContextAllowed(tx, row, auth.actor, assignment)) continue;
      if (!search || [row.details.title, row.clientName].some(v => v.toLocaleLowerCase('it-IT').includes(search))) candidates.push({ row, client });
    }
    const end = await auth.finish();
    const result = [];
    for (const { row, client } of candidates) {
      if (!options.manage && (!allowed(row, client, auth.person, directory, end)
        || !await folderContextAllowed(tx, row, auth.actor, assignment))) continue;
      result.push({ ...view(row), clientCurrent: folderClientMatches(row, client), practiceCurrent: await currentFolderPractice(tx, row),
        expired: !!row.details.expiresAt && new Date(row.details.expiresAt) <= await auth.finish() });
    }
    return result.sort((a, b) => a.clientName.localeCompare(b.clientName, 'it') || a.title.localeCompare(b.title, 'it') || a.id.localeCompare(b.id));
}
export async function listDriveFolders(db: PrismaClient, claimed: AuthSession, options: ListOptions = {}) {
  let ordinary: Awaited<ReturnType<typeof listInTransaction>>;
  try { ordinary = await transaction(db, tx => listInTransaction(tx, claimed, options)); }
  catch (error) {
    if (options.manage || options.context?.kind !== 'PRACTICE' || !folderAccessDenied(error) || !mayHaveAssignedFolders(claimed, options.context)) throw error;
    ordinary = [];
  }
  if (options.manage || !mayHaveAssignedFolders(claimed, options.context)) return ordinary;
  let assigned: typeof ordinary;
  try { assigned = await withTechnicalAssignmentRecipient(db, claimed, 'TechnicalPractice',
    (tx, state) => listInTransaction(tx, claimed, options, state), { timeout: 30_000 }); }
  catch (error) {
    if (!folderAccessDenied(error) && !(error instanceof TechnicalAssignmentError && error.code === 'UNAVAILABLE')) throw error;
    assigned = [];
  }
  return [...new Map([...ordinary, ...assigned].map(row => [row.id, row])).values()]
    .sort((a, b) => a.clientName.localeCompare(b.clientName, 'it') || a.title.localeCompare(b.title, 'it') || a.id.localeCompare(b.id));
}
