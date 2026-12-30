// Executed inside the pinned CRM image. There is no listener or path to a provider.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { networkInterfaces } from 'node:os';
import { writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';

assert.equal(import.meta.url, 'file:///app/wp19-gate.mjs');
assert.deepEqual(Object.keys(networkInterfaces()), ['lo']);
const rehearsal = process.env.WP19_LOOPBACK_80 === '1';
const database = rehearsal ? 'fai_crm' : 'wp19_gate_a';
process.env.DATABASE_URL = 'postgresql://postgres@127.0.0.1:5432/' + database;
process.env.COMMERCIAL_LEAD_INBOX_MODE = 'enforced';
let external = 0;
globalThis.fetch = () => { external++; throw Error('NO_EGRESS'); };
const load = createRequire(import.meta.url);
const { PrismaClient } = load('@prisma/client');
const { checkJournal, readJournal: readFixture } = load('./ops/wordpress-intake/wp19/journal.ts');
const readJournal = rehearsal ? load('./ops/wordpress-intake/wp19/operational-journal.ts').readFiniteJournal : readFixture;
const fixtureOrigin = 'https://wp19.synthetic.invalid';
const scope = rehearsal ? load('./ops/wordpress-intake/wp19/finite.ts') : null;
const { leadVisibilityWhere } = load('./src/lib/core-query-policy.ts');
const { canViewLead } = load('./src/lib/access-control.ts');
const { NextRequest } = load('next/server');
const { handleSecureLeadGatewayRequest } = load('./src/app/api/integrations/website/leads/v2/route.ts');
const { digestSecureLeadGatewayKey } = load('./src/lib/secure-lead-gateway-protocol.ts');
const { calculateLeadIdentityKeyDigest, LEAD_NORMALIZATION_VERSION, digestLeadIdentitySignals,
  normalizeLeadIdentitySignals, discoverLeadIdentityCandidates } = load('./src/lib/lead-identity.ts');
const { enqueueBusinessOutboxEvent } = load('./src/lib/business-event-backbone.ts');
const { createPrismaLeadIntakeConsumerOperations, runLeadIntakeConsumer } = load('./src/lib/lead-intake-consumer.ts');
const db = new PrismaClient();
const signing = Buffer.alloc(32, 'G');
const identity = Buffer.alloc(32, 87);
const keyId = 'synthetic-wordpress-v1';
const keyringPath = '/run/secrets/wp19-synthetic.json';
const identityPath = '/run/secrets/wp19-identity.json';
const batch = new Set(Array.from({ length: 24 }, (_, i) => 'WPFORM:19:ENTRY:' + (910001 + i)));
const accepted = new Map();
const first = 'WPFORM:19:ENTRY:910001';
const outside = new Set(['WPFORM:4:ENTRY:910001', 'WPFORM:4:ENTRY:910002', 'WPFORM:19:ENTRY:920001']);
let saved, preserved, stage = 'init';

async function initialize() {
  const [base] = await db.$queryRawUnsafe(
    'SELECT current_database() AS name,count(*)::int AS n FROM _prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL',
  );
  assert.equal(base.name, database);
  if (rehearsal) {
    const [scope] = await db.$queryRawUnsafe("SELECT shobj_description(oid, 'pg_database') AS label FROM pg_database WHERE datname=current_database()");
    assert.equal(scope.label, 'FAI_CRM_EPHEMERAL_TEST_ONLY_V1');
  }
  assert.equal(base.n, 79);
  assert.equal(await db.businessInboxEvent.count(), 0);
  assert.equal(await db.lead.count(), 0);
  const local = { flag: 'wx', mode: 0o600 };
  writeFileSync(keyringPath, JSON.stringify({ version: 1, keys: [{ keyId, secretBase64: signing.toString('base64') }] }), local);
  writeFileSync(identityPath, JSON.stringify({ version: 7, secretBase64: identity.toString('base64') }), local);
  await db.applicationFeatureGate.update({ where: { code: 'INTEGRATIONS' }, data: { enabled: true } });
  const key = await db.secureLeadGatewayKeyVersion.create({ data: {
    id: randomUUID(), keyId, producerCode: 'SYNTHETIC_WORDPRESS', version: 1,
    secretDigest: digestSecureLeadGatewayKey(signing), status: 'STAGED', acceptFrom: new Date(Date.now() - 60000),
  } });
  await db.secureLeadGatewayKeyVersion.update({ where: { id: key.id }, data: { status: 'ACTIVE' } });
  const admin = await db.user.create({ data: {
    email: 'admin@wp19.invalid', name: 'Synthetic', passwordHash: 'no-login', role: 'admin',
  } });
  if (process.env.WP19_PRIVATE_CYCLE === '1') {
    // The packaged app requires explicit activation evidence before a live session can survive a restart.
    await db.auditLog.create({ data: { actorId: admin.id, event: 'internal_session_registry_continuity',
      entityType: 'InternalSessionRegistry', entityId: 'registry',
      after: { enabled: true, version: 1, mode: 'registry', synthetic: true } } });
  }
  await db.internalSession.create({ data: {
    userId: admin.id, tokenDigest: Buffer.alloc(32, 19), expiresAt: new Date('2099-01-01T00:00:00Z'),
  } });
  await db.document.create({ data: { title: 'Synthetic only', fileName: 'fixture.txt', type: 'altro',
    mimeType: 'text/plain', sizeBytes: 4, storagePath: 'wp19/fixture.txt', uploadedById: admin.id } });
  const idKey = await db.leadIdentityKeyVersion.create({ data: {
    version: 7, normalizationVersion: LEAD_NORMALIZATION_VERSION,
    keyDigest: calculateLeadIdentityKeyDigest(identity), createdById: admin.id,
  } });
  await db.leadIdentityKeyVersion.update({ where: { id: idKey.id }, data: { status: 'ACTIVE', activatedAt: new Date() } });
  await db.privacyNoticeVersion.createMany({ data: [
    { noticeCode: 'SYNTHETIC_PRIVACY_NOTICE', noticeVersion: 'v1', purposeCode: 'SERVICE_REQUEST_FOLLOW_UP',
      legalBasisCode: 'PRE_CONTRACTUAL_MEASURES', evidenceKind: 'NOTICE_ACKNOWLEDGEMENT', contentHash: '1'.repeat(64) },
    { noticeCode: 'SYNTHETIC_MARKETING_NOTICE', noticeVersion: 'v1', purposeCode: 'DIRECT_MARKETING',
      legalBasisCode: 'CONSENT', evidenceKind: 'CONSENT', contentHash: '2'.repeat(64) },
  ] });
  await db.privacyNoticeVersion.updateMany({ where: { status: 'DRAFT' },
    data: { status: 'ACTIVE', effectiveFrom: new Date('2026-01-01T00:00:00.000Z') } });
  await db.commercialLeadSlaPolicyVersion.create({ data: {
    id: randomUUID(), policyCode: 'COMMERCIAL_FIRST_RESPONSE', version: 1, status: 'ACTIVE',
    calendarCode: 'CONTINUOUS_24X7', timezoneCode: 'UTC', responseTargetSeconds: 3600, createdById: admin.id,
  } });
  saved = await db.lead.create({ data: {
    firstName: 'Existing', lastName: 'Synthetic', email: 'case910024@example.invalid', phone: '+3900000910024',
    assignedToId: admin.id, source: 'WP4 fixture', notes: 'Preserve exactly',
  } });
  const signals = normalizeLeadIdentitySignals({ firstName: 'Existing', lastName: 'Synthetic',
    email: 'unrelated@wp19.invalid', phone: '+3900000999999' });
  const matches = await db.$transaction(tx => discoverLeadIdentityCandidates(tx, {
    identityKeyVersionId: idKey.id, signals: digestLeadIdentitySignals({ version: 7, secret: identity }, signals),
  }));
  assert.equal(matches.length, 1);
  assert.equal(matches[0].strongSignalCount, 0);
  assert.equal(matches[0].weakSignalCount, 1);
}

async function sideEffects() {
  const rows = await db.$queryRawUnsafe(
    "SELECT table_name FROM information_schema.tables WHERE table_schema='public' AND table_name ~ '(Outbox|^OrdinaryEmail|^Workflow|Communication|Notification|^Technical|^RecordUpdate|^InternalSession|^Selective|^UserPermission)' ORDER BY table_name",
  );
  const summary = {};
  for (const { table_name: name } of rows) {
    assert.match(name, /^[A-Za-z0-9]+$/);
    const [row] = await db.$queryRawUnsafe('SELECT count(*)::int AS n,md5(coalesce(string_agg(to_jsonb(t)::text, chr(10) ORDER BY to_jsonb(t)::text), $$empty$$)) AS d FROM "' + name + '" t');
    summary[name] = row;
  }
  assert.ok(summary.BusinessOutboxEvent && summary.WorkflowExecution && summary.OrdinaryEmailAttempt
    && summary.CommunicationIntentRecord && summary.WorkflowServiceMessage && summary.InternalSession.n === 1);
  return summary;
}

async function preservedRows() {
  const rows = await db.businessInboxEvent.findMany({
    include: { secureLeadGatewayReceipt: true, leadProjectionLedger: true, attempts: true },
    orderBy: { id: 'asc' },
  });
  return rows.filter(r => outside.has(JSON.parse(r.envelopeJson).source.submissionId));
}

async function resolve(body) {
  const event = JSON.parse(body);
  const row = await db.businessInboxEvent.findUnique({
    where: { keyDigest: event.idempotency.keyDigest }, include: { secureLeadGatewayReceipt: true },
  });
  if (!row) return null;
  assert.equal(row.payloadHash, event.idempotency.payloadHash);
  assert.deepEqual(JSON.parse(row.envelopeJson), event);
  assert.ok(row.secureLeadGatewayReceipt);
  return { id: row.id, receipt: 'slg2_' + row.secureLeadGatewayReceipt.id.replaceAll('-', '') };
}

async function submit(message) {
  const headers = new Headers();
  for (const line of message.headers) {
    const split = line.indexOf(':');
    if (!line.startsWith('Expect:')) headers.set(line.slice(0, split), line.slice(split + 1).trim());
  }
  const request = new NextRequest('http://local/api/integrations/website/leads/v2', {
    method: 'POST', headers, body: message.body, duplex: 'half',
  });
  const res = await handleSecureLeadGatewayRequest(request, {
    db, environment: { SECURE_LEAD_GATEWAY_MODE: 'enforced', FEATURE_INTEGRATIONS_ENABLED: 'true' }, keyringPath,
  });
  assert.equal(res.status, 202);
  return res.json();
}

function crashAt(point, message) {
  const child = spawnSync(process.execPath, ['--import', 'tsx', '/app/wp19-gate.mjs', point],
    { input: JSON.stringify(message), timeout: 20000 });
  assert.equal(child.status, point === 'before' ? 71 : 72);
  assert.equal(child.stdout.length, 0);
}

async function gateway(message) {
  const event = JSON.parse(message.body);
  const id = event.source.submissionId;
  const seed = message.op === 'seed';
  assert.equal(event.source.systemCode, 'WORDPRESS');
  assert.ok(seed ? !preserved && outside.has(id) : preserved && batch.has(id));
  if (!seed) {
    assert.equal(event.source.formCode, 'WP19RECOVERY');
    assert.match(event.source.formVersion, /^r1\.[0-9a-f]{64}$/);
    assert.deepEqual(event.privacy.marketing, { decision: 'NOT_COLLECTED' });
    assert.equal(event.payload.email, 'case' + id.split(':').at(-1) + '@example.invalid');
  }
  if (id === first) {
    crashAt('before', message);
    assert.equal(await resolve(message.body), null);
    // Independent fault scenario after a proven absent effect. Child exits without returning a receipt.
    crashAt('after', message);
    return { ok: true, uncertain: true };
  }
  const reply = await submit(message);
  if (id === 'WPFORM:19:ENTRY:910002') assert.deepEqual(await submit(message), reply);
  const found = await resolve(message.body);
  assert.equal(reply.receipt, found.receipt);
  if (!seed) {
    assert.ok(!accepted.has(id));
    accepted.set(id, found.id);
  }
  return reply;
}

async function consume(ids) {
  assert.ok(ids.length > 0 && ids.every(v => [...accepted.values()].includes(v)));
  const summary = await runLeadIntakeConsumer(createPrismaLeadIntakeConsumerOperations(db), {
    environment: {
      VNX01_LEAD_INTAKE_CONSUMER_ENABLED: '1', VNX01_LEAD_INTAKE_LEASE_OWNER_ID: randomUUID(),
      VNX01_LEAD_INTAKE_BATCH_SIZE: '24', VNX01_LEAD_INTAKE_RECOVERY_BATCH_SIZE: '24',
      VNX05_LEAD_INTAKE_PILOT_ENABLED: '1', VNX05_LEAD_INTAKE_INBOX_EVENT_IDS: JSON.stringify(ids),
      LEAD_IDENTITY_KEY_FILE: identityPath, WEBSITE_LEAD_MODE: 'disabled',
    }, logger: () => {},
  });
  assert.equal(summary.failed, 0);
  return summary;
}

async function resumeCheckpoint(input) {
  const { value, done } = await input[Symbol.asyncIterator]().next();
  assert.equal(done, false);
  if (value === 'ABORT' && process.env.WP19_PRIVATE_CYCLE === '1') {
    input.close();
    process.exitCode = 75;
    console.log('ABORTED');
    return false;
  }
  assert.equal(value, 'CONTINUE');
  return true;
}

async function main() {
  await initialize();
  let baseline, plan, frozen;
  const input = createInterface({ input: process.stdin });
  console.log('READY');
  for await (const line of input) {
    const message = JSON.parse(line);
    stage = message.op;
    let reply = { ok: true };
    if (['seed', 'accept'].includes(stage)) {
      reply = await gateway(message);
      await delay(1050); // Keep the real N12 rate limit unchanged.
    } else if (stage === 'reconcile') {
      const row = await resolve(message.body);
      assert.equal(JSON.parse(message.body).source.submissionId, first);
      assert.ok(row && !accepted.has(first));
      accepted.set(first, row.id);
      const stored = await db.businessInboxEvent.findUniqueOrThrow({ where: { id: row.id } });
      reply.key = stored.keyDigest;
      reply.payload = stored.payloadHash;
      reply.receipt = row.receipt;
    } else if (stage === 'freeze') {
      assert.deepEqual(message.approved.map(row => row.submission), [...batch]);
      assert.equal(new Set(message.approved.map(row => row.plan)).size, 1);
      plan = message.approved[0].plan;
      if (rehearsal) {
        frozen = message.approved;
        assert.equal(scope.checkScope(frozen, fixtureOrigin), plan);
        assert.throws(() => scope.checkScope(frozen.slice(1), fixtureOrigin));
        assert.throws(() => scope.checkScope(frozen, 'https://other.invalid'));
        const swapped = structuredClone(frozen);
        swapped[0].decision = 'QUARANTINE';
        swapped[23].decision = 'ADMIT';
        assert.throws(() => scope.checkScope(swapped, fixtureOrigin));
      }
      await db.$transaction(async tx => {
        for (const row of message.approved) {
          await tx.$executeRawUnsafe('INSERT INTO "Wp19RecoveryAdmission" VALUES ($1,$2,$3,$4,$5)',
            'SYNTHETIC_WORDPRESS',row.submission,row.plan,row.digest,row.payload);
        }
      });
      await assert.rejects(readJournal(db, plan), /WP19_JOURNAL_INCOMPLETE/);
      await assert.rejects(db.$executeRawUnsafe('UPDATE "Wp19RecoveryAdmission" SET plan=plan WHERE false'),
        /WP19_IMMUTABLE_ADMISSION/);
      preserved = await preservedRows();
      assert.equal(preserved.length, 3);
      assert.ok(preserved.every(r => r.state === 'AVAILABLE' && !r.attemptCount));
      await db.$transaction(tx => enqueueBusinessOutboxEvent(tx, {
        sourceInboxEventId: preserved[0].id, producerCode: 'WP19_OTHER', destinationCode: 'SYNTHETIC_ONLY',
      }));
      baseline = await sideEffects();
      assert.equal(baseline.BusinessOutboxEvent.n, 1);
      await assert.rejects(consume([preserved[0].id]), { code: 'ERR_ASSERTION' });
    } else if (stage === 'finish') {
      assert.equal(accepted.size, 24);
      const { ids, rows } = await readJournal(db, plan);
      assert.deepEqual(ids, [...accepted.values()]);
      assert.throws(() => checkJournal(plan, rows.slice(1)), /WP19_JOURNAL_INCOMPLETE/);
      for (const [change, denial] of [
        [{ receipt: null }, /WP19_JOURNAL_INCOMPLETE/],
        [{ receipt: rows[1].receipt }, /WP19_JOURNAL_INCOMPLETE/],
        [{ payload: '0'.repeat(64) }, /WP19_JOURNAL_CONFLICT/],
        [{ status: 'PROCESSING' }, /WP19_RECONCILE_ONLY/],
        [{ status: 'PROCESSED' }, /WP19_RECONCILE_ONLY/],
      ]) assert.throws(() => checkJournal(plan, [{ ...rows[0], ...change }, ...rows.slice(1)]), denial);
      await assert.rejects(readJournal(db, 'r1.' + '0'.repeat(64)), /WP19_JOURNAL_INCOMPLETE/);
      await db.$disconnect();
      console.log('PRE_PROJECTION');
      if (!await resumeCheckpoint(input)) return;
      stage = 'partial';
      for (const [phase, expected] of [['before-project', 73], ['after-project', 74]]) {
        const child = spawnSync(process.execPath, ['--import', 'tsx', '/app/wp19-gate.mjs', phase],
          { input: JSON.stringify({ plan, frozen }), timeout: 50000 });
        assert.equal(child.status, expected);
        assert.equal(await db.leadProjectionLedger.count(), expected === 73 ? 0 : 5);
      }
      const before = await db.leadProjectionLedger.findMany({ orderBy: { id: 'asc' } });
      assert.equal(before.length, 5);
      assert.deepEqual((await readJournal(db, plan)).ids, ids);
      await db.$disconnect();
      console.log('PARTIAL');
      if (!await resumeCheckpoint(input)) return;
      assert.deepEqual(await preservedRows(), preserved);
      assert.deepEqual(await sideEffects(), baseline);
      stage = 'resume';
      if (rehearsal) {
        const one = submission => scope.projectOne(db, fixtureOrigin, frozen, submission, identityPath);
        await assert.rejects(one(frozen[0].submission), /WP19_FINITE_DENIED/);
        await assert.rejects(one('WPFORM:4:ENTRY:910001'), /WP19_FINITE_DENIED/);
        for (const row of frozen.slice(5)) {
          assert.equal(await one(row.submission), row.decision === 'ADMIT' ? 'PROJECTED_NEW' : 'REVIEW_REQUIRED');
        }
      } else {
        const competing = await Promise.all([consume(ids), consume(ids)]);
        assert.equal(competing[0].claimed + competing[1].claimed, 19);
      }
      assert.equal((await consume(ids)).claimed, 0);
      assert.deepEqual(await db.leadProjectionLedger.findMany({ where: { inboxEventId: { in: ids.slice(0, 5) } },
        orderBy: { id: 'asc' } }), before);
      const ledger = await db.leadProjectionLedger.findMany({ where: { inboxEventId: { in: ids } } });
      assert.equal(ledger.length, 24);
      assert.deepEqual((await readJournal(db, plan)).ids, ids);
      assert.equal(ledger.filter(l => l.state === 'PROJECTED_NEW').length, 23);
      assert.equal(ledger.filter(l => l.state === 'REVIEW_REQUIRED' && !l.leadId).length, 1);
      assert.equal(await db.lead.count(), 24);
      assert.equal(await db.commercialLeadInboxItem.count(), 23);
      assert.equal(await db.lead.count({ where: { assignedToId: null, source: { startsWith: 'N10:WORDPRESS:WP19RECOVERY:r1.' } } }), 23);
      assert.equal(await db.privacyEvidenceReceipt.count({ where: { businessInboxEventId: { in: ids } } }), 24);
      assert.equal(await db.privacyEvidenceReceipt.count({ where: { businessInboxEventId: { in: ids }, purposeCode: 'DIRECT_MARKETING' } }), 0);
      assert.ok(ledger.every(l => l.privacyEvidenceCount === 1));
      stage = 'access';
      const fresh = await db.lead.findMany({ where: { assignedToId: null } });
      assert.equal(fresh.length, 23);
      for (const role of ['admin', 'direzione', 'amministrazione', 'commerciale', 'consulente',
        'backoffice', 'revisore', 'collaboratore_limitato']) {
        const actor = { userId: randomUUID(), role };
        const allowed = ['admin', 'direzione', 'amministrazione'].includes(role);
        assert.ok(fresh.every(record => canViewLead(actor, record) === allowed));
        const where = { AND: [leadVisibilityWhere(actor), { assignedToId: null }] };
        assert.equal(await db.lead.count({ where }), allowed ? fresh.length : 0);
      }
      assert.deepEqual(await db.lead.findUnique({ where: { id: saved.id } }), saved);
      assert.deepEqual(await preservedRows(), preserved);
      assert.equal(await db.secureLeadGatewayReceipt.count(), 27);
      assert.equal(await db.businessInboxEvent.count(), 27);
      assert.deepEqual(await sideEffects(), baseline);
      assert.equal(external, 0);
      console.log(JSON.stringify({ pass: true, receipts: ledger.length, new: 23, review: 1, unaffected: 3,
        external, deferred: 0, unchangedTables: Object.keys(baseline).length }));
      return;
    } else throw Error('UNEXPECTED_STAGE');
    console.log(JSON.stringify(reply));
  }
  throw Error('INCOMPLETE');
}

try {
  if (process.argv[2] === 'legacy') {
    // Only the fresh no-network fixture above, on schema79 before any WP19 objects.
    await initialize();
    const { syntheticLeadEventInputV1 } = load('./tests/fixtures/n10-lead-event-v1.ts');
    const { createLeadSubmittedEventV1 } = load('./src/lib/lead-event-contract.ts');
    const { admitBusinessInboxEvent } = load('./src/lib/business-event-backbone.ts');
    const data = syntheticLeadEventInputV1();
    const inserted = [];
    for (const id of [1, 2, 3]) {
      const row = await admitBusinessInboxEvent(db, createLeadSubmittedEventV1({
        ...data, eventId: randomUUID(), businessCorrelationId: randomUUID(),
        source: { ...data.source, submissionId: 'WPFORM:4:ENTRY:' + id },
      }));
      inserted.push(row.inboxEventId);
    }
    accepted.set('legacy', inserted[0]);
    assert.equal((await consume(inserted.slice(0, 1))).claimed, 1);
    assert.equal(await db.leadProjectionLedger.count({ where: { privacyEvidenceCount: 2 } }), 1);
    assert.equal(await db.businessInboxEvent.count({ where: { state: 'AVAILABLE', attemptCount: 0 } }), 2);
    assert.equal(external, 0);
    console.log('LEGACY_READY');
  } else if (process.argv[2] === 'before' || process.argv[2] === 'after') {
    const { readFileSync } = await import('node:fs');
    const message = JSON.parse(readFileSync(0, 'utf8'));
    assert.equal(JSON.parse(message.body).source.submissionId, first);
    if (process.argv[2] === 'before') process.exit(71);
    await submit(message);
    process.exit(72);
  } else if (['before-project', 'after-project'].includes(process.argv[2])) {
    const { readFileSync } = await import('node:fs');
    const { plan, frozen } = JSON.parse(readFileSync(0, 'utf8'));
    const { ids, rows } = await readJournal(db, plan);
    for (const row of rows) accepted.set(row.submission, row.id);
    if (process.argv[2] === 'before-project') process.exit(73);
    if (rehearsal) {
      for (const row of frozen.slice(0,5)) {
        assert.equal(await scope.projectOne(db, fixtureOrigin, frozen, row.submission, identityPath), 'PROJECTED_NEW');
      }
    } else assert.equal((await consume(ids.slice(0, 5))).claimed, 5);
    process.exit(74);
  } else {
    await main();
  }
} catch (error) {
  // Avoid logging envelopes, headers, database URLs, keys or provider responses.
  console.error('GATE_A_STOP', stage, error.code || error.name,
    error.stack?.match(/wp19-gate\.mjs:\d+:\d+/)?.[0] || 'internal',
    Number.isInteger(error.actual) ? error.actual : '');
  process.exitCode = 1;
} finally {
  await db.$disconnect();
}
