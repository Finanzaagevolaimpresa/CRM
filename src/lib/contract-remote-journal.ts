import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { Prisma, type PrismaClient } from '@prisma/client';
import type { AuthSession } from './auth';
import { canonicalSha256 as hash } from './canonical-json';
import { activationPlan, prepareActivation, createSyntheticIntent, reduceSyntheticIntent,
  type ActivationPlan, type SyntheticIntent, type SyntheticEvent, type NextInstruction } from './contract-activation-protocol';
import { assertContractSimulation, bytesSha256 } from './contract-signing-adapter';
import { ContractWorkflowError, canAccessOwnedContract, canOperateContractWorkspace, contractDigest } from './contract-workspace-policy';
import { admitOperationalDocumentInTransaction, admitContractOwnerSnapshot } from './operational-documents';
import { currentRecordUpdateUser } from './record-update-context';
import { lockInternalUser } from './internal-session-registry';
import { renderOperationalPdf } from './operational-document-pdf';
import { withSerializableTransaction } from './serializable';
import { sealContractRemote, openContractRemote, type RemoteEnvelope } from './contract-remote-envelope';
import { archiveContractWorkspaceFile } from './contract-workspace';
import { readPrivateDocumentBounded } from './storage';

type Tx = Prisma.TransactionClient;
export const contractRemoteSender = 'assistenza@finanzaagevolaimpresa.it' as const;
export type ContractRemoteQualification = {
  mode: 'SIMULATED_NOT_QUALIFIED'; encryptionKey: Uint8Array; configurationRevision: number; providerContractHash: string;
};
type IntentRow = { id: string; workspaceId: string; documentId: string; ownerId: string; ownerEpoch: number;
  actorId: string; sessionId: string; operationKey: string; confirmationHash: string; sealedPlan: RemoteEnvelope; originalDocumentId: string };
type ObservationRow = { revision: number; externalEventHash: string; eventHash: string; previousHash: string;
  observationHash: string; stateHash: string; sealedState: RemoteEnvelope; outcome: string; createdAt: Date };
type Loaded = { row: IntentRow; plan: ActivationPlan; intent: SyntheticIntent; rows: ObservationRow[] };
const zero = '0'.repeat(64), uuid = z.string().uuid();
function deny(code: ConstructorParameters<typeof ContractWorkflowError>[0] = 'DENIED'): never { throw new ContractWorkflowError(code); }
async function gate(db: PrismaClient, runtime: ContractRemoteQualification) {
  await assertContractSimulation(db);
  if (process.env.CONTRACT_REMOTE_QUALIFICATION !== '1' || runtime.mode !== 'SIMULATED_NOT_QUALIFIED'
    || runtime.encryptionKey.length !== 32 || !Number.isSafeInteger(runtime.configurationRevision) || runtime.configurationRevision < 1
    || !contractDigest.safeParse(runtime.providerContractHash).success) deny('UNAVAILABLE');
}
async function admission(tx: Tx, actor: AuthSession, documentId: string) {
  const data = await admitOperationalDocumentInTransaction(tx, actor, uuid.parse(documentId));
  if (data.row.kind !== 'CONTRACT' || !canOperateContractWorkspace(data.auth.actor)) deny();
  const revision = await tx.contractWorkspaceRevision.findUnique({ where: { documentId }, include: { workspace: true } });
  if (!revision || !canAccessOwnedContract(data.auth.actor, revision.workspace.ownerId)) deny();
  await lockInternalUser(tx, revision.workspace.ownerId);
  const owner = await currentRecordUpdateUser(tx, revision.workspace.ownerId);
  if (!owner || !canOperateContractWorkspace(owner)) deny();
  await admitContractOwnerSnapshot(tx, owner, documentId);
  await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${'contract-workspace:' + revision.workspaceId},0))::text`;
  const workspace = await tx.contractWorkspace.findUniqueOrThrow({ where: { id: revision.workspaceId } });
  if (workspace.ownerId !== owner.id) deny('STALE');
  return { ...data, revision, workspace, owner, now: await data.auth.finish() };
}
function original(data: Awaited<ReturnType<typeof admission>>) {
  return renderOperationalPdf({ title: 'Contratto', content: data.row.content, reference: data.row.id, status: 'Versione originale per firma' });
}
function current(data: Awaited<ReturnType<typeof admission>>, runtime: ContractRemoteQualification) {
  return { actor: data.auth.actor, ownerId: data.owner.id, ownerEpoch: data.owner.recordUpdateEpoch, ownerActive: true,
    workspaceId: data.workspace.id, documentId: data.workspace.currentDocumentId, revision: data.revision.revision,
    contentHash: data.row.contentHash, senderRevision: runtime.configurationRevision, providerContractHash: runtime.providerContractHash };
}
const previewInput = z.object({ commandId: uuid, documentId: uuid, contentHash: contractDigest,
  recipients: activationPlan.shape.recipients, expiresInDays: z.union([z.literal(1), z.literal(7), z.literal(30)]),
  delivery: z.enum(['EMAIL', 'LINK']) }).strict();
const previewPayload = z.object({ plan: activationPlan, issuedAt: z.string().datetime(), sessionId: uuid, actorId: z.string() }).strict();

/** Produces a sealed, short-lived confirmation bound to this session. No intent
 * and no email/signature request exists until confirmContractRemote succeeds. */
export async function previewContractRemote(db: PrismaClient, actor: AuthSession, raw: unknown, runtime: ContractRemoteQualification) {
  await gate(db, runtime);
  const input = previewInput.parse(raw);
  if (input.recipients.some(r => !r.email.endsWith('.invalid.test'))) deny('UNAVAILABLE');
  return withSerializableTransaction(db, async tx => {
    const data = await admission(tx, actor, input.documentId);
    const decision = await tx.operationalDocumentDecision.findUnique({ where: { documentId: input.documentId } });
    if (data.workspace.currentDocumentId !== input.documentId || data.row.contentHash !== input.contentHash) deny('STALE');
    if (!decision || decision.contentHash !== input.contentHash || !data.clientId || data.snapshot.missing.length || !data.snapshot.termsConfirmed) deny('INCOMPLETE');
    const sender = { address: contractRemoteSender, replyTo: contractRemoteSender, configurationRevision: runtime.configurationRevision };
    const { expiresInDays, ...selection } = input;
    const plan: ActivationPlan = { ...selection, workspaceId: data.workspace.id, revision: data.revision.revision,
      ownerId: data.owner.id, ownerEpoch: data.owner.recordUpdateEpoch, originalSha256: bytesSha256(original(data)),
      sender, messageHash: hash({ documentId: input.documentId, contentHash: input.contentHash, sender, recipients: input.recipients, delivery: input.delivery }),
      expiresAt: new Date(data.now.getTime() + expiresInDays * 86400_000).toISOString(),
      providerContractHash: runtime.providerContractHash, previewConfirmed: true, recipientConfirmed: true };
    const prepared = prepareActivation(plan, current(data, runtime), data.now);
    const token = sealContractRemote({ plan: prepared.plan, issuedAt: data.now.toISOString(), sessionId: data.auth.registry.id, actorId: data.auth.actor.id },
      runtime.encryptionKey, 'contract-remote-preview-v1');
    await data.auth.finish();
    return { token, confirmationHash: prepared.confirmationDigest, sender, recipients: plan.recipients, expiresAt: plan.expiresAt, delivery: plan.delivery };
  });
}

function chainHash(intentId: string, row: Pick<ObservationRow, 'revision' | 'externalEventHash' | 'eventHash' | 'previousHash' | 'stateHash' | 'outcome'>) {
  return hash({ intentId, revision: row.revision, eventKey: row.externalEventHash, eventHash: row.eventHash,
    previousHash: row.previousHash, stateHash: row.stateHash, outcome: row.outcome });
}
async function load(tx: Tx, id: string, runtime: ContractRemoteQualification): Promise<Loaded> {
  const [row] = await tx.$queryRaw<IntentRow[]>`SELECT * FROM "ContractRemoteIntent" WHERE id=${uuid.parse(id)}::uuid`;
  if (!row) deny();
  const plan = activationPlan.parse(openContractRemote(row.sealedPlan, runtime.encryptionKey, 'contract-remote-plan:' + row.id));
  if (hash(plan) !== row.confirmationHash || plan.commandId !== row.id || plan.documentId !== row.documentId
    || plan.workspaceId !== row.workspaceId || plan.ownerId !== row.ownerId || plan.ownerEpoch !== row.ownerEpoch
    || hash({ commandId: plan.commandId, plan: hash(plan) }) !== row.operationKey) deny('INTEGRITY');
  const rows = await tx.$queryRaw<ObservationRow[]>`SELECT * FROM "ContractRemoteObservation" WHERE "intentId"=${id}::uuid ORDER BY revision`;
  if (!rows.length || rows.length > 257) deny('INTEGRITY');
  let previousHash = zero, intent: SyntheticIntent | undefined;
  for (const [index, record] of rows.entries()) {
    const state = openContractRemote(record.sealedState, runtime.encryptionKey, `contract-remote-state:${id}:${record.revision}`) as SyntheticIntent;
    if (record.revision !== index + 1 || record.previousHash !== previousHash || record.observationHash !== chainHash(id, record)
      || hash(state) !== record.stateHash || state.version !== index || state.binding !== row.confirmationHash
      || state.key !== row.operationKey || state.protocol !== 'CONTRACT_PHASE_A_SIMULATED_ONLY' || record.outcome !== state.stage) deny('INTEGRITY');
    previousHash = record.observationHash; intent = state;
  }
  return { row, plan, intent: intent!, rows };
}
async function append(tx: Tx, state: SyntheticIntent, id: string, event: unknown, previousHash: string, runtime: ContractRemoteQualification) {
  const revision = state.version + 1, eventId = (event as { id: string }).id;
  const row = { revision, externalEventHash: hash(eventId), eventHash: hash(event), previousHash, stateHash: hash(state), outcome: state.stage };
  const sealed = JSON.stringify(sealContractRemote(state, runtime.encryptionKey, `contract-remote-state:${id}:${revision}`));
  await tx.$executeRaw`INSERT INTO "ContractRemoteObservation"
    (id,"intentId",revision,"externalEventHash","eventHash","previousHash","observationHash","stateHash","sealedState",outcome)
    VALUES (${randomUUID()}::uuid,${id}::uuid,${revision},${row.externalEventHash},${row.eventHash},${previousHash},
    ${chainHash(id,row)},${row.stateHash},${sealed}::jsonb,${state.stage})`;
}
export async function confirmContractRemote(db: PrismaClient, actor: AuthSession,
  input: { token: unknown; confirmationHash: string; previewConfirmed: boolean; recipientConfirmed: boolean }, runtime: ContractRemoteQualification) {
  await gate(db, runtime);
  if (input.previewConfirmed !== true || input.recipientConfirmed !== true) deny();
  const preview = previewPayload.parse(openContractRemote(input.token, runtime.encryptionKey, 'contract-remote-preview-v1'));
  return withSerializableTransaction(db, async tx => {
    const data = await admission(tx, actor, preview.plan.documentId), plan = preview.plan;
    if (data.auth.registry.id !== preview.sessionId || data.auth.actor.id !== preview.actorId) deny();
    const age = data.now.getTime() - new Date(preview.issuedAt).getTime();
    if (age < 0 || age > 15 * 60_000 || plan.originalSha256 !== bytesSha256(original(data))) deny('STALE');
    if (plan.sender.address !== contractRemoteSender || plan.sender.replyTo !== contractRemoteSender) deny('STALE');
    const prepared = prepareActivation(plan, current(data, runtime), data.now);
    const intent = createSyntheticIntent(prepared, input.confirmationHash);
    const existing = await tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM "ContractRemoteIntent" WHERE "documentId"=${plan.documentId}::uuid`;
    for (const row of existing) {
      const previous = await load(tx, row.id, runtime);
      if (row.id === plan.commandId) {
        if (previous.row.confirmationHash !== input.confirmationHash || previous.row.sessionId !== data.auth.registry.id) deny('STALE');
        await data.auth.finish(); return { id: row.id, replay: true };
      }
      if (previous.intent.stage !== 'REVOKED' || !['NONE', 'CONFIRMED'].includes(previous.intent.cancellation)) deny('STALE');
    }
    const originalDocumentId = await archiveContractWorkspaceFile(tx, { id: 'contract-remote-original-' + plan.commandId,
      bytes: original(data), clientId: data.clientId!, actorId: data.auth.actor.id, title: 'Originale contratto · revisione ' + plan.revision });
    const sealedPlan = JSON.stringify(sealContractRemote(plan, runtime.encryptionKey, 'contract-remote-plan:' + plan.commandId));
    await tx.$executeRaw`INSERT INTO "ContractRemoteIntent" (id,"workspaceId","documentId","ownerId","ownerEpoch","actorId","sessionId",
      "operationKind","operationKey","confirmationHash","originalSha256","signerSetHash","providerContractHash","sealedPlan","expiresAt","originalDocumentId")
      VALUES (${plan.commandId}::uuid,${plan.workspaceId}::uuid,${plan.documentId}::uuid,${plan.ownerId},${plan.ownerEpoch},${data.auth.actor.id},
      ${data.auth.registry.id}::uuid,'REMOTE_SIGNATURE',${prepared.operationKey},${prepared.confirmationDigest},${plan.originalSha256},
      ${hash(plan.recipients)},${plan.providerContractHash},${sealedPlan}::jsonb,${new Date(plan.expiresAt)},${originalDocumentId})`;
    await append(tx, intent, plan.commandId, { id: plan.commandId, type: 'PREPARED', binding: intent.binding }, zero, runtime);
    await data.auth.finish(); return { id: plan.commandId, replay: false };
  });
}
async function accessLoaded(tx: Tx, actor: AuthSession, id: string, runtime: ContractRemoteQualification) {
  const [reference] = await tx.$queryRaw<Array<{ documentId: string }>>`SELECT "documentId" FROM "ContractRemoteIntent" WHERE id=${uuid.parse(id)}::uuid`;
  if (!reference) deny();
  const auth = await admission(tx, actor, reference.documentId), loaded = await load(tx, id, runtime);
  if (loaded.row.ownerId !== auth.owner.id || loaded.row.ownerEpoch !== auth.owner.recordUpdateEpoch) deny('STALE');
  return { auth, loaded };
}
function safeView(loaded: Loaded) {
  return { id: loaded.row.id, documentId: loaded.row.documentId, stage: loaded.intent.stage, mail: loaded.intent.mail,
    cancellation: loaded.intent.cancellation, expiresAt: loaded.intent.expiresAt, localAccess: loaded.intent.localAccess,
    history: loaded.rows.map(r => ({ revision: r.revision, stage: r.outcome, at: r.createdAt })) };
}
export async function readContractRemote(db: PrismaClient, actor: AuthSession, id: string, runtime: ContractRemoteQualification) {
  await gate(db, runtime);
  return withSerializableTransaction(db, async tx => {
    const { auth, loaded } = await accessLoaded(tx, actor, id, runtime);
    await auth.auth.finish();
    return { ...safeView(loaded), localAccess: loaded.intent.localAccess && new Date(loaded.intent.expiresAt) > auth.now
      && auth.workspace.currentDocumentId === loaded.row.documentId };
  });
}

/** One durable transition is committed before the caller can perform an effect.
 * A process dying after SUBMIT leaves SUBMITTING, which admits QUERY only. */
export async function transitionContractRemote(db: PrismaClient, actor: AuthSession, id: string,
  event: SyntheticEvent, runtime: ContractRemoteQualification) {
  await gate(db, runtime);
  if (event.type === 'ARCHIVED') deny('INTEGRITY'); // Only the verified archive transaction may complete it.
  return withSerializableTransaction(db, async tx => {
    const { auth, loaded } = await accessLoaded(tx, actor, id, runtime);
    if (event.type === 'SUBMIT' && (auth.workspace.currentDocumentId !== loaded.row.documentId
      || loaded.plan.providerContractHash !== runtime.providerContractHash
      || loaded.plan.sender.configurationRevision !== runtime.configurationRevision
      || loaded.plan.originalSha256 !== bytesSha256(original(auth)))) deny('STALE');
    if (event.type === 'SUBMIT') {
      const saved = await tx.document.findUniqueOrThrow({ where: { id: loaded.row.originalDocumentId } });
      if (saved.checksum !== loaded.plan.originalSha256
        || bytesSha256(await readPrivateDocumentBounded(saved.storagePath, 2 * 1024 * 1024)) !== loaded.plan.originalSha256) deny('INTEGRITY');
    }
    let before = loaded.intent, previousHash = loaded.rows.at(-1)!.observationHash;
    const followups: NextInstruction[] = [];
    // A superseded revision is closed locally before accepting a late receipt.
    // It may still archive an artifact already verified for that old revision.
    if (auth.workspace.currentDocumentId !== loaded.row.documentId && before.localAccess) {
      const revokeEvent = { id: randomUUID(), binding: before.binding, type: 'REVOKE' as const };
      const revoked = reduceSyntheticIntent(before, revokeEvent, auth.now);
      followups.push(...revoked.instructions);
      await append(tx, revoked.intent, id, revokeEvent, previousHash, runtime);
      const refreshed = await load(tx, id, runtime); before = refreshed.intent; previousHash = refreshed.rows.at(-1)!.observationHash;
    }
    const result = reduceSyntheticIntent(before, event, await auth.auth.finish());
    if (!result.replay) await append(tx, result.intent, id, event, previousHash, runtime);
    const instructions: NextInstruction[] = [];
    for (const instruction of [...new Set([...followups, ...result.instructions])]) {
      if (['SUBMIT_ONCE', 'REQUEST_CANCELLATION'].includes(instruction)) {
        // A cancellation can be requested by both revocation and a late provider
        // acceptance. Its durable claim is shared; neither path may resend it.
        const inserted = await tx.$executeRaw`INSERT INTO "ContractRemoteDispatch" ("intentId",kind,"operationKey")
          VALUES (${id}::uuid,${instruction},${hash({ operationKey: loaded.row.operationKey, instruction })})
          ON CONFLICT ("intentId",kind) DO NOTHING`;
        if (!inserted) continue;
      }
      instructions.push(instruction);
    }
    await auth.auth.finish();
    return { replay: result.replay, instructions, stage: result.intent.stage,
      operationKey: loaded.row.operationKey, plan: loaded.plan, state: result.intent };
  });
}

export interface ContractRemoteSimulator {
  kind: 'SIMULATED_NOT_QUALIFIED';
  perform(instruction: NextInstruction, operationKey: string, plan: ActivationPlan): Promise<SyntheticEvent[]>;
  retrieve?(operationKey: string, plan: ActivationPlan): Promise<{ artifact: Uint8Array; validationReport: Uint8Array }>;
}

/** Durable archival of the same simulated artifact, even after expiry/revision.
 * It never changes the contract's legal signature or payment state. */
export async function archiveContractRemote(db: PrismaClient, actor: AuthSession, id: string,
  files: { artifact: Uint8Array; validationReport: Uint8Array }, runtime: ContractRemoteQualification) {
  await gate(db, runtime);
  if (!files.artifact.length || files.artifact.length > 2 * 1024 * 1024 || files.validationReport.length > 100_000) deny('INTEGRITY');
  return withSerializableTransaction(db, async tx => {
    const { auth, loaded } = await accessLoaded(tx, actor, id, runtime), state = loaded.intent;
    if (!['ARCHIVE_PENDING', 'ARCHIVED'].includes(state.stage) || !state.artifact
      || bytesSha256(files.artifact) !== state.artifact.sha256 || bytesSha256(files.validationReport) !== state.artifact.evidenceHash) deny('INTEGRITY');
    const report = z.object({ kind: z.literal('SIMULATED_NOT_QUALIFIED'), documentId: uuid, originalSha256: contractDigest,
      signerSetHash: contractDigest, artifactSha256: contractDigest }).strict().parse(JSON.parse(Buffer.from(files.validationReport).toString('utf8')));
    if (report.documentId !== loaded.plan.documentId || report.originalSha256 !== loaded.plan.originalSha256
      || report.signerSetHash !== hash(loaded.plan.recipients) || report.artifactSha256 !== state.artifact.sha256) deny('INTEGRITY');
    const source = await tx.document.findUniqueOrThrow({ where: { id: loaded.row.originalDocumentId } });
    if (bytesSha256(await readPrivateDocumentBounded(source.storagePath, 2 * 1024 * 1024)) !== loaded.plan.originalSha256) deny('INTEGRITY');
    const existing = await tx.$queryRaw<Array<{ artifactSha256: string; validationReportHash: string }>>`
      SELECT "artifactSha256","validationReportHash" FROM "ContractRemoteArtifactEvidence" WHERE "intentId"=${id}::uuid`;
    if (existing.length && (state.stage !== 'ARCHIVED' || existing[0].artifactSha256 !== state.artifact.sha256
      || existing[0].validationReportHash !== state.artifact.evidenceHash)) deny('INTEGRITY');
    // Replayed archives verify the actual stored bytes as well as ledger hashes.
    const artifactDocumentId = await archiveContractWorkspaceFile(tx, { id: 'contract-remote-artifact-' + id, bytes: files.artifact,
      clientId: auth.clientId!, actorId: auth.owner.id, title: 'Firma simulata — non qualificata' });
    const validationReportDocumentId = await archiveContractWorkspaceFile(tx, { id: 'contract-remote-verification-' + id,
      bytes: files.validationReport, clientId: auth.clientId!, actorId: auth.owner.id, title: 'Verifica simulata del contratto',
      format: 'VALIDATION_JSON' });
    if (existing.length) { await auth.auth.finish(); return { archived: true, replay: true }; }
    await tx.$executeRaw`INSERT INTO "ContractRemoteArtifactEvidence" ("intentId","documentId","artifactDocumentId","validationReportDocumentId",
      "originalSha256","artifactSha256","validationReportHash","signerSetEvidenceHash","trustStatusEvidenceHash")
      VALUES (${id}::uuid,${loaded.plan.documentId}::uuid,${artifactDocumentId},${validationReportDocumentId},${loaded.plan.originalSha256},
      ${state.artifact.sha256},${state.artifact.evidenceHash},${hash(loaded.plan.recipients)},${hash('SIMULATED_NOT_QUALIFIED')})`;
    const event = { type: 'ARCHIVED' as const, id: randomUUID(), binding: state.binding, artifactSha256: state.artifact.sha256,
      evidenceHash: state.artifact.evidenceHash, originalVerified: true as const };
    const next = reduceSyntheticIntent(state, event, await auth.auth.finish());
    await append(tx, next.intent, id, event, loaded.rows.at(-1)!.observationHash, runtime);
    await auth.auth.finish(); return { archived: true, replay: false };
  });
}
/** No worker or HTTP callback is installed. This qualification entry point has
 * the same loopback/sentinel gates as the signing test service. Real provider
 * credentials, arbitrary endpoints and SMTP are deliberately not accepted. */
export async function executeContractRemote(db: PrismaClient, actor: AuthSession, id: string,
  event: SyntheticEvent & { type: 'SUBMIT' | 'RECONCILE' | 'REVOKE' }, runtime: ContractRemoteQualification, simulator: ContractRemoteSimulator) {
  await gate(db, runtime);
  if (simulator.kind !== 'SIMULATED_NOT_QUALIFIED') deny('UNAVAILABLE');
  const admitted = await transitionContractRemote(db, actor, id, event, runtime);
  const queue = [...admitted.instructions];
  let processed = 0;
  while (queue.length) {
    if (++processed > 8) deny('INTEGRITY');
    const instruction = queue.shift()!;
    if (instruction === 'MANUAL_REVIEW') continue;
    if (instruction === 'RETRIEVE_AND_ARCHIVE') {
      try {
        if (!simulator.retrieve) deny('UNAVAILABLE');
        const files = await simulator.retrieve(admitted.operationKey, admitted.plan);
        await archiveContractRemote(db, actor, id, files, runtime);
      } catch {
        await transitionContractRemote(db, actor, id, { id: randomUUID(), binding: admitted.state.binding, type: 'ARCHIVE_FAILED' }, runtime);
      }
      continue;
    }
    let observations: SyntheticEvent[];
    try { observations = await simulator.perform(instruction, admitted.operationKey, admitted.plan); }
    catch {
      if (['SUBMIT_ONCE', 'REQUEST_CANCELLATION'].includes(instruction))
        await transitionContractRemote(db, actor, id, { id: randomUUID(), binding: admitted.state.binding, type: 'TIMEOUT' }, runtime);
      return readContractRemote(db, actor, id, runtime);
    }
    for (const observation of observations) {
      const next = await transitionContractRemote(db, actor, id, observation, runtime);
      queue.push(...next.instructions);
    }
  }
  return readContractRemote(db, actor, id, runtime);
}
