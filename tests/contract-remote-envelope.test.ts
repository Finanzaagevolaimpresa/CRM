import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { sealContractRemote, openContractRemote } from '../src/lib/contract-remote-envelope';

test('encrypted snapshots are bound to their intent/revision and reveal no recipient', () => {
  const key = randomBytes(32), payload = { recipient: 'synthetic@customer.invalid.test', version: 'v1' };
  const a = sealContractRemote(payload, key, 'intent-a:1'), b = sealContractRemote(payload, key, 'intent-a:1');
  assert.notEqual(a.ciphertext, b.ciphertext);
  assert.ok(!JSON.stringify(a).includes(payload.recipient));
  assert.deepEqual(openContractRemote(a, key, 'intent-a:1'), payload);
  assert.throws(() => openContractRemote(a, key, 'intent-b:1'));
  assert.throws(() => openContractRemote(a, key, 'intent-a:2'));
  assert.throws(() => openContractRemote(a, randomBytes(32), 'intent-a:1'));
  assert.throws(() => openContractRemote({ ...a, tag: '0'.repeat(32) }, key, 'intent-a:1'));
  assert.throws(() => sealContractRemote(payload, randomBytes(16), 'intent-a:1'));
});
