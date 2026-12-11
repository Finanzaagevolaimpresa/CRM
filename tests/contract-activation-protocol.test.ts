import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { prepareActivation, createSyntheticIntent, reduceSyntheticIntent, syntheticAccessCurrent,
  type SyntheticIntent, type SyntheticEvent, type CurrentAuthority, type ActivationPlan } from '../scripts/contracts/activation-protocol';
import { contractInvitationCommand } from '../src/lib/contract-workspace-policy';
const now = new Date('2026-12-04T10:00:00Z');
function fixture() {
  const plan: ActivationPlan = { commandId: randomUUID(), workspaceId: randomUUID(), documentId: randomUUID(), revision: 1,
    contentHash: 'a'.repeat(64), originalSha256: 'b'.repeat(64), ownerId: 'owner-a', ownerEpoch: 1,
    recipients: [{ identityId: randomUUID(), email: 'signer-a@invalid.test', order: 1 }, { identityId: randomUUID(), email: 'signer-b@invalid.test', order: 2 }],
    sender: { address: 'sender@invalid.test', replyTo: 'reply@invalid.test', configurationRevision: 1 },
    messageHash: 'c'.repeat(64), expiresAt: '2026-12-05T10:00:00.000Z', delivery: 'EMAIL', providerContractHash: 'd'.repeat(64),
    previewConfirmed: true, recipientConfirmed: true };
  const current: CurrentAuthority = { actor: { id: 'owner-a', role: 'commerciale', active: true }, ownerId: plan.ownerId,
    ownerEpoch: plan.ownerEpoch, ownerActive: true, workspaceId: plan.workspaceId, documentId: plan.documentId,
    revision: plan.revision, contentHash: plan.contentHash, senderRevision: 1, providerContractHash: plan.providerContractHash };
  const prepared = prepareActivation(plan, current, now), intent = createSyntheticIntent(prepared, prepared.confirmationDigest);
  return { plan, current, prepared, intent };
}
function event(intent: SyntheticIntent, fields: Omit<SyntheticEvent, 'id' | 'binding'> | Record<string, unknown>) {
  return { id: randomUUID(), binding: intent.binding, ...fields };
}
function apply(intent: SyntheticIntent, fields: Record<string, unknown>, at = now) { return reduceSyntheticIntent(intent, event(intent, fields), at); }
function waiting(intent: SyntheticIntent) {
  return apply(apply(intent, { type: 'SUBMIT' }).intent, { type: 'ACCEPTED', reference: 'synthetic:one', authenticated: true }).intent;
}
function signature(intent: SyntheticIntent) {
  return { type: 'SIGNATURE', reference: 'synthetic:one', authenticated: true, kind: 'SIMULATED_NOT_QUALIFIED',
    originalSha256: intent.originalSha256, signerSetHash: intent.signerSetHash, artifactSha256: 'e'.repeat(64),
    evidenceHash: 'f'.repeat(64), independentlyVerified: true };
}

test('phase A uses the existing ownership ceiling: two Commerciali, Admin and all excluded roles', () => {
  const { plan, current } = fixture();
  assert(prepareActivation(plan, current, now));
  assert(prepareActivation(plan, { ...current, actor: { id: 'admin', role: 'admin' } }, now));
  for (const role of ['commerciale', 'consulente', 'backoffice', 'amministrazione', 'direzione', 'revisore', 'collaboratore_limitato'])
    assert.throws(() => prepareActivation(plan, { ...current, actor: { id: 'owner-b', role } }, now));
  const planB = { ...plan, ownerId: 'owner-b' }, currentB = { ...current, ownerId: 'owner-b', actor: { id: 'owner-b', role: 'commerciale' } };
  assert(prepareActivation(planB, currentB, now)); assert.throws(() => prepareActivation(planB, current, now));
  for (const change of [{ active: false }, { technicalRestricted: true }, { permissionOverrides: [{ permission: 'contract.write', allowed: false }] }])
    assert.throws(() => prepareActivation(plan, { ...current, actor: { ...current.actor, ...change } }, now));
});

test('confirmation binds version, owners, sender, Reply-To, recipient order, message, expiration and delivery', () => {
  const { plan, current, prepared } = fixture();
  for (const patch of [
    { recipients: [...plan.recipients].reverse() }, { messageHash: '1'.repeat(64) }, { delivery: 'LINK' },
    { expiresAt: '2026-12-06T10:00:00.000Z' }, { sender: { ...plan.sender, replyTo: 'different@invalid.test' } },
  ]) {
    const changed = prepareActivation({ ...plan, ...patch }, current, now);
    assert.throws(() => createSyntheticIntent(changed, prepared.confirmationDigest));
  }
  for (const patch of [{ ownerActive: false }, { ownerEpoch: 2 }, { revision: 2 }, { documentId: randomUUID() },
    { contentHash: '1'.repeat(64) }, { senderRevision: 2 }, { providerContractHash: '2'.repeat(64) }])
    assert.throws(() => prepareActivation(plan, { ...current, ...patch }, now));
  assert.throws(() => createSyntheticIntent({ ...prepared, operationKey: '0'.repeat(64) }, prepared.confirmationDigest));
});

test('API invitation expiration matches the three UI choices and rejects arbitrary days', () => {
  const { plan } = fixture(), input = { commandId: plan.commandId, documentId: plan.documentId, contentHash: plan.contentHash,
    recipient: 'signer@invalid.test', signerName: 'Synthetic Signer', delivery: 'LINK', previewConfirmed: true, recipientConfirmed: true };
  for (const expiresInDays of [1, 7, 30]) assert(contractInvitationCommand.safeParse({ ...input, expiresInDays }).success);
  for (const expiresInDays of [0, 2, 6, 8, 29, 31, 1.5]) assert(!contractInvitationCommand.safeParse({ ...input, expiresInDays }).success);
});

test('durable intent precedes submit; unknown results permit reconciliation but never another submit', () => {
  let { intent } = fixture();
  const first = apply(intent, { type: 'SUBMIT' }); assert.deepEqual(first.instructions, ['SUBMIT_ONCE']); intent = first.intent;
  intent = apply(intent, { type: 'TIMEOUT' }).intent; assert.equal(intent.stage, 'UNKNOWN');
  assert.throws(() => apply(intent, { type: 'SUBMIT' }));
  assert.deepEqual(apply(intent, { type: 'RECONCILE' }).instructions, ['QUERY_BY_OPERATION_KEY']);
  intent = apply(intent, { type: 'ACCEPTED', reference: 'synthetic:one', authenticated: true }).intent;
  assert.equal(intent.mail, 'NOT_SENT');
  intent = apply(intent, { type: 'MAIL_ACCEPTED', reference: 'synthetic:mail', authenticated: true }).intent;
  assert.equal(intent.mail, 'ACCEPTED'); assert.notEqual(intent.mail, 'DELIVERED');
  assert.throws(() => apply(intent, { type: 'DELIVERED', reference: 'synthetic:one', authenticated: true }));
  assert.equal(apply(intent, { type: 'DELIVERED', reference: 'synthetic:mail', authenticated: true }).intent.mail, 'DELIVERED');
});

test('same receipt replays without another effect; reused event ID with changed bytes is rejected', () => {
  const { intent } = fixture(), command = event(intent, { type: 'SUBMIT' }), first = reduceSyntheticIntent(intent, command, now);
  assert.deepEqual(reduceSyntheticIntent(first.intent, command, now).instructions, []);
  assert.equal(reduceSyntheticIntent(first.intent, command, now).intent.version, 1);
  assert.throws(() => reduceSyntheticIntent(first.intent, { ...command, type: 'RECONCILE' }, now));
  assert.throws(() => reduceSyntheticIntent(first.intent, { ...command, id: randomUUID(), binding: '0'.repeat(64) }, now));
});

test('PR274-R1: a terminal receipt can bind only its already-submitted operation, without an ACCEPTED event', () => {
  for (const timeout of [false, true]) {
    let intent = apply(fixture().intent, { type: 'SUBMIT' }).intent;
    if (timeout) intent = apply(intent, { type: 'TIMEOUT' }).intent;
    const proof = { ...signature(intent), operationKey: intent.key };
    for (const patch of [{ operationKey: undefined }, { operationKey: '0'.repeat(64) }, { authenticated: false },
      { reference: 'foreign' }, { originalSha256: '0'.repeat(64) }, { signerSetHash: '0'.repeat(64) }, { independentlyVerified: false }])
      assert.throws(() => apply(intent, { ...proof, ...patch }));
    const recovered = apply(intent, proof);
    assert.equal(recovered.intent.remoteReference, 'synthetic:one');
    assert.equal(recovered.intent.stage, 'ARCHIVE_PENDING');
    assert.deepEqual(recovered.instructions, ['RETRIEVE_AND_ARCHIVE']);
    assert.equal(recovered.intent.mail, 'NOT_SENT');
    assert.throws(() => apply(recovered.intent, { ...proof, reference: 'synthetic:other' }));
    assert.throws(() => apply(recovered.intent, { ...proof, operationKey: '0'.repeat(64) }));
    assert.deepEqual(apply(recovered.intent, proof).instructions, []);
  }
  const { intent } = fixture();
  const proof = { ...signature(intent), operationKey: intent.key };
  assert.throws(() => apply(intent, proof));
  assert.throws(() => apply(apply(intent, { type: 'REVOKE' }).intent, proof));
});

test('PR274-R1: cancellation learns the reference only after submission and closure; late proof cannot reopen access', () => {
  let intent = apply(fixture().intent, { type: 'SUBMIT' }).intent;
  intent = apply(intent, { type: 'TIMEOUT' }).intent;
  const cancelled = { type: 'CANCELLED', reference: 'synthetic:one', operationKey: intent.key, authenticated: true };
  assert.throws(() => apply(intent, cancelled));
  intent = apply(intent, { type: 'REVOKE' }).intent;
  for (const patch of [{ operationKey: undefined }, { operationKey: '0'.repeat(64) }, { authenticated: false }, { reference: 'foreign' }])
    assert.throws(() => apply(intent, { ...cancelled, ...patch }));
  const late = apply(intent, { ...signature(intent), operationKey: intent.key });
  assert.equal(late.intent.localAccess, false); assert.equal(late.intent.artifact, null);
  assert.deepEqual(late.instructions, ['MANUAL_REVIEW']);
  for (const at of [intent, apply(intent, { type: 'TIMEOUT' }).intent]) {
    const closed = apply(at, cancelled);
    assert.equal(closed.intent.cancellation, 'CONFIRMED'); assert.equal(closed.intent.localAccess, false);
    assert.equal(closed.intent.remoteReference, 'synthetic:one'); assert.deepEqual(closed.instructions, []);
    assert.deepEqual(apply(closed.intent, cancelled).instructions, []);
    assert.throws(() => apply(closed.intent, { ...cancelled, reference: 'synthetic:other' }));
  }
  const fresh = fixture().intent;
  assert.throws(() => apply(apply(fresh, { type: 'REVOKE' }).intent, { ...cancelled, operationKey: fresh.key }));
});

test('forged, partial, reordered or invalid signature evidence never advances to archive', () => {
  const intent = waiting(fixture().intent), proof = signature(intent);
  for (const patch of [{ authenticated: false }, { independentlyVerified: false }, { originalSha256: '0'.repeat(64) },
    { signerSetHash: '0'.repeat(64) }, { reference: 'synthetic:other' }, { kind: 'QUALIFIED' }])
    assert.throws(() => apply(intent, { ...proof, ...patch }));
  assert.equal(intent.stage, 'WAITING_SIGNER');
});

test('archive failure retries retrieval only and completion requires matching original, artifact and evidence', () => {
  let intent = waiting(fixture().intent);
  intent = apply(intent, signature(intent)).intent; assert.equal(intent.stage, 'ARCHIVE_PENDING');
  intent = apply(intent, { type: 'ARCHIVE_FAILED' }).intent;
  assert.deepEqual(apply(intent, { type: 'RECONCILE' }).instructions, ['RETRIEVE_AND_ARCHIVE']);
  assert.throws(() => apply(intent, { type: 'SUBMIT' }));
  const archive = { type: 'ARCHIVED', artifactSha256: 'e'.repeat(64), evidenceHash: 'f'.repeat(64), originalVerified: true };
  for (const patch of [{ artifactSha256: '0'.repeat(64) }, { evidenceHash: '0'.repeat(64) }, { originalVerified: false }])
    assert.throws(() => apply(intent, { ...archive, ...patch }));
  intent = apply(intent, archive).intent; assert.equal(intent.stage, 'ARCHIVED');
  assert.deepEqual(apply(intent, signature(intent)).instructions, []);
  assert.equal(apply(intent, { type: 'ACCEPTED', reference: 'synthetic:one', authenticated: true }).intent.stage, 'ARCHIVED');
});

test('revoke during an uncertain submission closes local access; late acceptance requires remote cancellation', () => {
  let intent = apply(fixture().intent, { type: 'SUBMIT' }).intent;
  intent = apply(intent, { type: 'TIMEOUT' }).intent;
  intent = apply(intent, { type: 'REVOKE' }).intent;
  assert.equal(intent.localAccess, false); assert.equal(intent.cancellation, 'REQUIRED');
  const late = apply(intent, { type: 'ACCEPTED', reference: 'synthetic:one', authenticated: true });
  assert.deepEqual(late.instructions, ['REQUEST_CANCELLATION']); intent = late.intent;
  const signedLate = apply(intent, signature(intent)); assert.equal(signedLate.intent.stage, 'REVOKED');
  assert.deepEqual(signedLate.instructions, ['MANUAL_REVIEW']); assert.equal(signedLate.intent.artifact, null);
  intent = apply(intent, { type: 'CANCELLED', reference: 'synthetic:one', authenticated: true }).intent;
  assert.equal(intent.cancellation, 'CONFIRMED');
  assert.equal(apply(intent, { type: 'ACCEPTED', reference: 'synthetic:one', authenticated: true }).intent.cancellation, 'CONFIRMED');
});

test('expiry and revision replacement close access; an old receipt cannot update a new revision', () => {
  const f = fixture(), late = new Date('2026-12-06T10:00:00Z');
  assert.throws(() => prepareActivation(f.plan, f.current, late));
  assert.equal(syntheticAccessCurrent(f.intent, late), false);
  assert.throws(() => reduceSyntheticIntent(f.intent, event(f.intent, { type: 'SUBMIT' }), late));
  const documentId = randomUUID(), second = prepareActivation({ ...f.plan, commandId: randomUUID(), documentId, revision: 2 },
    { ...f.current, revision: 2, documentId }, now), next = createSyntheticIntent(second, second.confirmationDigest);
  assert.throws(() => reduceSyntheticIntent(next, event(f.intent, { type: 'ACCEPTED', reference: 'synthetic:one', authenticated: true }), now));
  assert.equal(next.stage, 'PREPARED');
});

test('serialized double clicks claim one synthetic submission; a copied link does not imply an invitation email', async () => {
  let { intent } = fixture(), serial = Promise.resolve();
  const instructions: string[] = [];
  // Test journal: serialization represents the required durable CAS contract.
  // This memory fixture is deliberately not a production persistence adapter.
  const transact = (command: unknown) => {
    const task = serial.then(() => {
      const result = reduceSyntheticIntent(intent, command, now); intent = result.intent;
      instructions.push(...result.instructions);
    }); serial = task.catch(() => {}); return task;
  };
  const results = await Promise.allSettled([transact(event(intent, { type: 'SUBMIT' })), transact(event(intent, { type: 'SUBMIT' }))]);
  assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
  assert.deepEqual(instructions, ['SUBMIT_ONCE']);
  const f = fixture(), p = prepareActivation({ ...f.plan, delivery: 'LINK' }, f.current, now);
  const linked = waiting(createSyntheticIntent(p, p.confirmationDigest));
  assert.equal(linked.mail, 'NOT_SENT');
  assert.throws(() => apply(linked, { type: 'MAIL_ACCEPTED', reference: 'synthetic:mail', authenticated: true }));
});

for (const closure of ['expiry', 'revocation'] as const) {
  test(`PR272-R1: ${closure} closes signer access while the verified artifact remains recoverable`, () => {
    let intent = waiting(fixture().intent);
    const proof = signature(intent);
    intent = apply(intent, proof).intent;
    intent = apply(intent, { type: 'ARCHIVE_FAILED' }).intent;
    const at = closure === 'expiry' ? new Date('2026-12-05T10:00:00Z') : now;
    if (closure === 'revocation') intent = apply(intent, { type: 'REVOKE' }).intent;
    const recovery = apply(intent, { type: 'RECONCILE' }, at);
    intent = recovery.intent;
    assert.equal(syntheticAccessCurrent(intent, at), false);
    assert.equal(intent.localAccess, false);
    assert.equal(intent.stage, 'ARCHIVE_PENDING');
    assert.equal(intent.cancellation, 'NONE');
    assert.deepEqual(recovery.instructions, ['RETRIEVE_AND_ARCHIVE']);
    assert.throws(() => apply(intent, { type: 'SUBMIT' }, at));
    // A later duplicate signature cannot discard the already verified artifact.
    const duplicate = apply(intent, proof, at);
    assert.equal(duplicate.intent.stage, 'ARCHIVE_PENDING');
    assert.deepEqual(duplicate.instructions, []);
    const archived = { type: 'ARCHIVED', artifactSha256: proof.artifactSha256, evidenceHash: proof.evidenceHash, originalVerified: true };
    for (const patch of [{ artifactSha256: '0'.repeat(64) }, { evidenceHash: '0'.repeat(64) }, { originalVerified: false }])
      assert.throws(() => apply(intent, { ...archived, ...patch }, at));
    assert.throws(() => reduceSyntheticIntent(intent, { ...event(intent, archived), binding: '0'.repeat(64) }, at));
    intent = apply(intent, archived, at).intent;
    assert.equal(intent.stage, 'ARCHIVED');
    assert.equal(syntheticAccessCurrent(intent, at), false);
    assert.deepEqual(intent.artifact, { sha256: proof.artifactSha256, evidenceHash: proof.evidenceHash });
    assert.deepEqual(apply(intent, { type: 'RECONCILE' }, at).instructions, []);
    assert.throws(() => apply(intent, { type: 'SUBMIT' }, at));
  });
}

test('PR272-R1: closing access after archive retains its completion and never requests cancellation', () => {
  let intent = waiting(fixture().intent);
  const proof = signature(intent);
  intent = apply(intent, proof).intent;
  intent = apply(intent, { type: 'ARCHIVED', artifactSha256: proof.artifactSha256, evidenceHash: proof.evidenceHash, originalVerified: true }).intent;
  for (const at of [now, new Date('2026-12-06T10:00:00Z')]) {
    const closed = apply(intent, { type: 'REVOKE' }, at);
    assert.equal(closed.intent.stage, 'ARCHIVED');
    assert.equal(closed.intent.cancellation, 'NONE');
    assert.equal(syntheticAccessCurrent(closed.intent, at), false);
    assert.deepEqual(closed.instructions, []);
    assert.equal(apply(closed.intent, proof, at).intent.stage, 'ARCHIVED');
  }
});

test('PR272-R2: distinct repeated revocations preserve pending, uncertain and confirmed cancellation', () => {
  let intent = waiting(fixture().intent);
  const revoke = event(intent, { type: 'REVOKE' });
  const first = reduceSyntheticIntent(intent, revoke, now);
  assert.deepEqual(first.instructions, ['REQUEST_CANCELLATION']);
  intent = first.intent;
  for (const state of ['REQUIRED', 'UNKNOWN', 'CONFIRMED']) {
    if (state === 'UNKNOWN') intent = apply(intent, { type: 'TIMEOUT' }).intent;
    if (state === 'CONFIRMED') intent = apply(intent, { type: 'CANCELLED', reference: 'synthetic:one', authenticated: true }).intent;
    const repeated = apply(intent, { type: 'REVOKE' });
    assert.equal(repeated.intent.cancellation, state);
    assert.equal(repeated.intent.localAccess, false);
    assert.deepEqual(repeated.instructions, []);
    const replay = reduceSyntheticIntent(repeated.intent, revoke, now);
    assert.equal(replay.replay, true);
    assert.equal(replay.intent.cancellation, state);
    assert.deepEqual(replay.instructions, []);
    intent = repeated.intent;
  }
});

test('PR272-R2: a never-submitted invitation can be revoked repeatedly without a remote operation', () => {
  let { intent } = fixture();
  for (let count = 0; count < 2; count++) {
    const closed = apply(intent, { type: 'REVOKE' }); intent = closed.intent;
    assert.equal(intent.stage, 'REVOKED');
    assert.equal(intent.cancellation, 'NONE');
    assert.deepEqual(closed.instructions, []);
    assert.throws(() => apply(intent, { type: 'SUBMIT' }));
  }
});
