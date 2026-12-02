import test from 'node:test';
import assert from 'node:assert/strict';
import { canAccessOwnedContract, canExportContract, contractInvitationCommand } from '../src/lib/contract-workspace-policy';
import { bytesSha256, simulatedSignature, verifySimulatedSignature } from '../src/lib/contract-signing-adapter';
test('contract ownership is independent of source read grants and overrides', () => {
  const owner = { role: 'commerciale', userId: 'owner', active: true };
  assert.equal(canAccessOwnedContract(owner, 'owner'), true);
  assert.equal(canAccessOwnedContract(owner, 'other'), false);
  assert.equal(canAccessOwnedContract({ role: 'admin' }, 'other'), true);
  for (const role of ['direzione', 'consulente', 'revisore', 'backoffice', 'amministrazione', 'collaboratore_limitato']) {
    assert.equal(canAccessOwnedContract({ role, userId: 'owner', permissionOverrides: [{ permission: 'contract.write', allowed: true }] }, 'owner'), false);
    assert.equal(canExportContract({ role }), false);
  }
  assert.equal(canAccessOwnedContract({ ...owner, active: false }, 'owner'), false);
  assert.equal(canExportContract(owner), false);
  assert.equal(canExportContract({ role: 'admin' }), true);
  // The repository's mandatory ceiling exempts Admin; preserve that rule.
  assert.equal(canExportContract({ role: 'admin', technicalRestricted: true }), true);
  assert.equal(canAccessOwnedContract({ ...owner, technicalRestricted: true }, 'owner'), false);
  assert.equal(canExportContract({ role: 'admin', permissionOverrides: [{ permission: 'document.download', allowed: false }] }), false);
  assert.equal(canAccessOwnedContract({ ...owner, permissionOverrides: [{ permission: 'contract.write', allowed: false }] }, 'owner'), false);
});
test('invitation requires explicit preview, recipient confirmation and bounded expiry', () => {
  const input = { commandId: '00000000-0000-4000-8000-000000000001', documentId: '00000000-0000-4000-8000-000000000002',
    contentHash: 'a'.repeat(64), recipient: 'signer@sample.invalid.test', signerName: 'Cliente sintetico',
    expiresInDays: 7, delivery: 'LINK', previewConfirmed: true, recipientConfirmed: true };
  assert.equal(contractInvitationCommand.safeParse(input).success, true);
  for (const mutation of [{ previewConfirmed: false }, { recipientConfirmed: false }, { expiresInDays: 31 }, { expiresInDays: 0 }, { recipient: 'x' }])
    assert.equal(contractInvitationCommand.safeParse({ ...input, ...mutation }).success, false);
});
test('provider simulator binds original, signer and version; never certifies qualification', () => {
  const original = Buffer.from('%PDF-1.4 synthetic original');
  const request = { requestId: 'test', original, originalSha256: bytesSha256(original), recipientSha256: 'a'.repeat(64), versionId: 'one', acceptedAt: '2026-12-01T10:00:00.000Z' };
  const signed = simulatedSignature(request);
  assert.equal(signed.kind, 'SIMULATED_NOT_QUALIFIED');
  verifySimulatedSignature(request, signed);
  for (const changed of [{ versionId: 'two' }, { originalSha256: 'b'.repeat(64) }, { recipientSha256: 'c'.repeat(64) },
    { signedBytes: Buffer.from('tampered') }, { evidence: { ...signed.evidence, verification: 'QUALIFIED' } }])
    assert.throws(() => verifySimulatedSignature(request, { ...signed, ...changed }));
});
