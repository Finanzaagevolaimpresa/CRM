// Separate processes on restored synthetic databases. Never initialize a transport.
import assert from 'node:assert/strict';
import { networkInterfaces } from 'node:os';
import { randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
assert.equal(import.meta.url, 'file:///app/tests/wp19/reopen.mjs');
assert.deepEqual(Object.keys(networkInterfaces()), ['lo']);
let stage = 'init', external = 0;
const phase = process.argv[2];
assert.ok(['return', 'earlier', 'later', 'restart'].includes(phase));
const target = phase === 'return' ? 'wp19_return' : 'fai_crm_test';
Object.assign(process.env, {
  DATABASE_URL: 'postgresql://postgres@127.0.0.1:5432/' + target + '?schema=public',
  APP_ENV: 'test', NODE_ENV: 'development', AI_ORCHESTRATOR_DB_TESTS_CONFIRMED: '1', RUN_DB_TESTS: '1',
  AI_ORCHESTRATOR_DB_TEST_SENTINEL: 'FAI_CRM_EPHEMERAL_TEST_ONLY_V1', INTERNAL_SESSION_MODE: 'registry',
  PRIVILEGED_ACCESS_MODE: 'enforced', COMMERCIAL_LEAD_INBOX_MODE: 'enforced',
  PRIVILEGED_STEP_UP_KEY_VERSION: '1', AUTH_COOKIE_NAME: 'fai_ephemeral_wp19',
  APP_ORIGIN: 'http://localhost:3059', FEATURE_INTEGRATIONS_ENABLED: 'true', LOGIN_THROTTLE_MODE: 'disabled',
  PRIVILEGED_STEP_UP_SECRET: 'wp19-ephemeral-synthetic-only-' + '0'.repeat(32),
  AUTH_SECRET: 'wp19-ephemeral-offline-fixture-' + '1'.repeat(32),
});
globalThis.fetch = () => { external++; throw Error('NO_EGRESS'); };
const load = createRequire(import.meta.url);
const { PrismaClient } = load('@prisma/client');
const { readJournal } = load('../../ops/wordpress-intake/wp19/journal.ts');
const db = new PrismaClient();
const { createPrismaLeadIntakeConsumerOperations, runLeadIntakeConsumer } = load('../../src/lib/lead-intake-consumer.ts');
const { enqueueBusinessOutboxEvent } = load('../../src/lib/business-event-backbone.ts');
const { resolveLeadDuplicateCase } = load('../../src/lib/lead-duplicate-resolution.ts');
const { prepareWorkflowPendingOnce, captureWorkflowLeadReceiptAfterCommit } = load('../../src/lib/workflow-native-runner.ts');
const { enrollWorkflowReceiptInTransaction, workflowEnrollmentSourceCurrent } = load('../../src/lib/workflow-executions.ts');
const { ordinaryReceiptSource } = load('../../src/lib/wp19-recovery.ts');
const keyFilePath = '/run/secrets/wp19-identity.json';
writeFileSync(keyFilePath, JSON.stringify({ version: 7, secretBase64: Buffer.alloc(32, 87).toString('base64') }),
  { flag: 'wx', mode: 0o600 });
async function consume(ids) {
  const result = await runLeadIntakeConsumer(createPrismaLeadIntakeConsumerOperations(db), {
    environment: { VNX01_LEAD_INTAKE_CONSUMER_ENABLED: '1', VNX01_LEAD_INTAKE_LEASE_OWNER_ID: randomUUID(),
      VNX01_LEAD_INTAKE_BATCH_SIZE: '24', VNX01_LEAD_INTAKE_RECOVERY_BATCH_SIZE: '24',
      VNX05_LEAD_INTAKE_PILOT_ENABLED: '1', VNX05_LEAD_INTAKE_INBOX_EVENT_IDS: JSON.stringify(ids),
      LEAD_IDENTITY_KEY_FILE: keyFilePath, WEBSITE_LEAD_MODE: 'disabled' }, logger: () => {},
  });
  assert.equal(result.failed, 0);
  return result.claimed;
}

async function noSend(ids) {
  const receipt = { inboxEventId: { in: ids } };
  assert.equal(await db.secureLeadGatewayReceipt.count({ where: receipt }), 24);
  assert.equal(await db.secureLeadGatewayReceipt.count({ where: { ...receipt, inboxEvent: ordinaryReceiptSource } }), 0);
  const receipts = await db.secureLeadGatewayReceipt.findMany({ where: receipt, select: { id: true } });
  assert.equal(await db.workflowEnrollment.count({ where: { sourceReceiptId: { in: receipts.map(r => r.id) } } }), 0);
  assert.equal(await db.businessOutboxEvent.count({ where: { sourceInboxEventId: { in: ids } } }), 0);
  assert.equal(await db.ordinaryEmailAttempt.count(), 0);
  assert.equal(await db.communicationIntentRecord.count(), 0);
  assert.equal(await db.workflowServiceMessage.count(), 0);
  assert.equal(await db.businessInboxEvent.count({ where: { state: 'AVAILABLE', attemptCount: 0 } }), 3);
  assert.equal(await db.document.count({ where: { storagePath: 'wp19/fixture.txt' } }), 1);
  assert.equal(await db.internalSession.count({ where: { tokenDigest: Buffer.alloc(32, 19), revokedAt: null } }), 1);
  assert.equal(external, 0);
}

async function qualify() {
  const [settings] = await db.$queryRawUnsafe('SELECT current_database() AS name');
  assert.equal(settings.name, target);
  const { ids } = await readJournal(db, process.argv[3]);
  assert.equal(new Set(ids).size, 24);
  const condition = { inboxEventId: { in: ids } };
  if (phase === 'return') {
    stage = 'partial';
    const before = await db.leadProjectionLedger.findMany({ orderBy: { id: 'asc' } });
    assert.equal(before.length, 5);
    assert.equal(await consume(ids), 19);
    assert.equal(await consume(ids), 0);
    assert.deepEqual(await db.leadProjectionLedger.findMany({ where: { id: { in: before.map(v => v.id) } },
      orderBy: { id: 'asc' } }), before);
    await noSend(ids);
    console.log('PASS WP19 return preserved 5, resumed 19, replay 0');
    return;
  }
  process.env.WORKFLOW_NATIVE_PREPARATION_MODE = 'enabled';
  process.env.WORKFLOW_SERVICE_EXECUTION_MODE = 'enabled';
  const { serviceFixture } = load('../workflow/service-fixture.ts');
  const { createWorkflowServiceCommand } = load('../../src/lib/workflow-service-runner.ts');
  const { beginWorkflowServiceInvocation, admitWorkflowService } = load('../../src/lib/workflow-service-authority.ts');
  const { planWorkflowService } = load('../../src/lib/workflow-service-planning.ts');
  if (phase === 'restart') {
    stage = 'reopen';
    assert.equal(await consume(ids), 0);
    for (const id of ids) await captureWorkflowLeadReceiptAfterCommit(db, id);
    assert.equal(await db.leadProjectionLedger.count({ where: condition }), 24);
    assert.equal(await db.workflowEnrollment.count(), 2);
    await noSend(ids);
    console.log('PASS WP19 restart, same receipts, no deferred communication');
    return;
  }
  stage = 'rule';
  const fixture = await serviceFixture(db);
  stage = 'grant';
  const { rule, grant, received } = await fixture.create('LEAD_ACCEPTED');
  stage = 'scoped-consume';
  assert.equal(await consume(ids), phase === 'earlier' ? 24 : 0);
  const active = await db.workflowAutomation.findUniqueOrThrow({ where: { id: rule.id } });
  assert.equal(await db.leadProjectionLedger.count({ where: { ...condition, state: 'PROJECTED_NEW',
    completedAt: { gte: active.updatedAt } } }), phase === 'earlier' ? 23 : 0);
  await noSend(ids);
  stage = 'identity';
  const prior = await db.lead.findFirstOrThrow({ where: { source: 'WP4 fixture' } });
  const held = await db.leadProjectionLedger.findFirstOrThrow({
    where: { ...condition, state: 'REVIEW_REQUIRED' }, include: { duplicateCase: true },
  });
  const result = await resolveLeadDuplicateCase(db, { caseId: held.duplicateCase.id,
    expectedCaseVersion: held.duplicateCase.version, outcome: 'LINK_EXISTING_NO_OVERWRITE', selectedLeadId: prior.id,
    reasonCode: 'SYNTHETIC_OFFLINE_MATCH', actorUserId: fixture.admin.user.id,
    actorSessionId: fixture.admin.session.sessionId }, { keyFilePath });
  assert.equal(result.state, 'RESOLVED_EXISTING');
  assert.deepEqual(await db.lead.findUnique({ where: { id: prior.id } }), prior);
  await noSend(ids);
  stage = 'explicit-retry';
  const receipt = await db.secureLeadGatewayReceipt.findUniqueOrThrow({ where: { inboxEventId: held.inboxEventId } });
  await assert.rejects(db.$transaction(tx => enrollWorkflowReceiptInTransaction(tx, { actor: fixture.admin.user,
    finish: async () => new Date() }, { receiptId: receipt.id, automationId: rule.id }, false)), /WORKFLOW_SOURCE_SUPPRESSED/);
  assert.equal(await workflowEnrollmentSourceCurrent(db, { leadId: prior.id, sourceReceiptId: receipt.id,
    sourceHash: held.sourceRecordHash }), false);
  await assert.rejects(db.$transaction(tx => enqueueBusinessOutboxEvent(tx, { sourceInboxEventId: ids[0],
    producerCode: 'SYNTHETIC', destinationCode: 'OFFLINE' })), /BUSINESS_OUTBOX_SOURCE_INVALID/);
  stage = 'delegated';
  const cmd = createWorkflowServiceCommand(grant.id,fixture.runtime);
  const run = await beginWorkflowServiceInvocation(db,cmd.invocation,cmd.proof,fixture.runtime);
  assert.equal(run.replay, false);
  await db.$transaction(async tx => {
    const auth = await admitWorkflowService(tx,run.invocation,fixture.runtime);
    await planWorkflowService(tx,auth,fixture.runtime,50);
  });
  stage = 'native';
  await prepareWorkflowPendingOnce(db,fixture.admin.session,{ automationId: rule.id,limit: 50 });
  assert.equal(await db.workflowEnrollment.count({ where: { sourceReceiptId: received.receipt.id } }), 1);
  assert.equal(await db.workflowEnrollment.count(), 1);
  await noSend(ids);
  stage = 'same-contact';
  const other = await fixture.intake.receive(false, 'DENIED', 'WP4_SYNTHETIC_910024');
  const otherCase = await db.leadProjectionLedger.findUniqueOrThrow({
    where: { inboxEventId: other.receipt.inboxEventId }, include: { duplicateCase: true },
  });
  assert.equal(otherCase.state, 'REVIEW_REQUIRED');
  await resolveLeadDuplicateCase(db, { caseId: otherCase.duplicateCase.id,
    expectedCaseVersion: otherCase.duplicateCase.version, outcome: 'LINK_EXISTING_NO_OVERWRITE', selectedLeadId: prior.id,
    reasonCode: 'SYNTHETIC_SECOND_ORIGIN', actorUserId: fixture.admin.user.id,
    actorSessionId: fixture.admin.session.sessionId }, { keyFilePath });
  assert.deepEqual(await db.lead.findUnique({ where: { id: prior.id } }), prior);
  assert.equal(await db.workflowEnrollment.count({ where: { leadId: prior.id, sourceReceiptId: other.receipt.id } }), 1);
  assert.equal(await db.workflowEnrollment.count(), 2);
  await noSend(ids);
  console.log('PASS WP19', phase, 'cutoff, both planners, duplicate, retry, unrelated and same-person WP4 preserved');
}
try { await qualify(); } catch (error) {
  for (const m of String(error.stack).matchAll(/(?:[\w.-]+\.ts:\d+:\d+|(?:Unknown|Invalid|Argument|Expected|Provided) [\w\W]{1,14}[a-zA-Z0-9_]+)/g))
    if (/^[A-Za-z0-9_.: \x60-]+$/.test(m[0])) console.log('STOP WP19 trace', m[0]);
  console.log('STOP WP19', stage, String(error.code || error.name).slice(0,20),
    error.stack?.match(/reopen\.mjs:\d+:\d+/)?.[0] || 'internal',
    /^[A-Z0-9_]{3,70}$/.test(error.message) ? error.message : 'redacted',
    Number.isInteger(error.actual) ? error.actual : '');
  process.exitCode = 1;
} finally { await db.$disconnect(); }
