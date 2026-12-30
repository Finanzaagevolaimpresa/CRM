import assert from 'node:assert/strict';
import test from 'node:test';
import { syntheticLeadEventInputV1 } from './fixtures/n10-lead-event-v1';
import { createLeadSubmittedEventV1, parseLeadSubmittedEventV1 } from '../src/lib/lead-event-contract';

const ordinary = syntheticLeadEventInputV1();
const source = { systemCode: 'WORDPRESS', formCode: 'WP19RECOVERY', formVersion: 'r1.' + 'a'.repeat(64),
  submissionId: 'WPFORM:19:ENTRY:910001' };
const missing = { ...ordinary, source, privacy: { service: ordinary.privacy.service,
  marketing: { decision: 'NOT_COLLECTED' } } };

test('WP19 keeps non-collection distinct from either documented answer across serialization', () => {
  const absent = createLeadSubmittedEventV1(missing);
  assert.deepEqual(parseLeadSubmittedEventV1(JSON.parse(JSON.stringify(absent))), absent);
  assert.deepEqual(absent.privacy.marketing, { decision: 'NOT_COLLECTED' });
  assert.deepEqual(absent.privacy.service, ordinary.privacy.service);
  const variants = ['GRANTED', 'DENIED'].map(decision => createLeadSubmittedEventV1({
    ...ordinary, source, privacy: { ...ordinary.privacy, marketing: { ...ordinary.privacy.marketing, decision } },
  }));
  assert.deepEqual(variants.map(event => event.privacy.marketing.decision), ['GRANTED', 'DENIED']);
  assert.equal(new Set([...variants, absent].map(event => event.idempotency.payloadHash)).size, 3);
  assert.equal(new Set([...variants, absent].map(event => event.idempotency.keyDigest)).size, 1);
  assert.throws(() => parseLeadSubmittedEventV1({ ...absent, privacy: variants[1].privacy }));
});

test('WP19 refuses ambiguous evidence, alternate origins, invalid plans, WP4 and WP6', () => {
  for (const marketing of [null, {}, { decision: 'GRANTED' }, { decision: 'DENIED' },
    { decision: 'NOT_COLLECTED', noticeCode: 'UNPROVEN' }, { ...ordinary.privacy.marketing, decision: 'NOT_COLLECTED' }]) {
    assert.throws(() => createLeadSubmittedEventV1({ ...missing, privacy: { ...missing.privacy, marketing } }));
  }
  for (const candidate of [ordinary.source, { ...source, systemCode: 'OTHER' }, { ...source, formVersion: 'v1' },
    ...[4, 6].map(form => ({ ...source, submissionId: 'WPFORM:' + form + ':ENTRY:910001' })),
    { ...source, submissionId: 'WPFORM:19:ENTRY:01' }]) {
    assert.throws(() => createLeadSubmittedEventV1({ ...missing, source: candidate }));
  }
});
