// Private return entrypoint. No HTTP, framework bootstrap, recovery writer, or background job.
// Admission is mounted read-only and its digest pinned separately by the qualified controller.
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { PrismaClient } from '@prisma/client';
const load = createRequire(import.meta.url);
const { verifiedAcquisitionEvent } = load('../../../src/lib/lead-acquisition-contract.ts');
const { isWp19RecoverySource } = load('../../../src/lib/lead-event-contract.ts');
const hash = (x) => createHash('sha256').update(x).digest('hex');
const hex = /^[a-f0-9]{64}$/;
function need(ok) { if (!ok) throw Error('WP19_PRIVATE_CHECK'); }
function readAdmission() {
  const name = '/run/wp19/return.json';
  const info = fs.lstatSync(name);
  need(info.isFile() && info.nlink === 1 && info.size > 0 && info.size < 64000);
  const bytes = fs.readFileSync(name);
  need(hash(bytes) === process.env.WP19_RETURN_SHA256);
  const p = JSON.parse(bytes);
  need(p.protocol === 'WP19_PRIVATE_V1' && p.database === 'fai_crm' && p.stage === 'BEFORE_RELEASE');
  need(['attempt','target','cluster','catalog','ledger','issuer','review','manifest','ddl','source',
    'admission','preserved'].every(k => typeof p[k] === 'string' && hex.test(p[k])));
  need(p.attempt === process.env.WP19_ATTEMPT && p.target === process.env.WP19_TARGET_SHA256);
  need(/^[1-9][0-9]{0,9}$/.test(p.oid) && typeof p.oid === 'string');
  need(/^r1\.[a-f0-9]{64}$/.test(p.plan) && ['EMPTY','ADMITTED'].includes(p.phase));
  need(p.ddl === 'd9cdb7ee15bd6203fcf6eaaef4e0e268f5c9798df21477f4f4c2c2a3246bc2a8');
  need(hash(fs.readFileSync(import.meta.dirname + '/20261228180000_wp19_finite_recovery/migration.sql')) === p.ddl);
  return p;
}
async function inspect(tx, p) {
  const [m] = await tx.$queryRawUnsafe(`SELECT current_database() AS db,current_user::text AS actor,
    (SELECT oid::text FROM pg_database WHERE datname=current_database()) AS oid,
    current_setting('transaction_read_only') AS ro, current_setting('default_transaction_read_only') AS def,
    encode(sha256(convert_to(system_identifier::text,'UTF8')),'hex') AS cluster FROM pg_control_system()`);
  need(m && m.ro === 'on' && m.def === 'on' && m.actor === 'pg_read_all_data'
    && m.cluster === p.cluster && m.oid === p.oid && m.db === p.database);
  const [schema] = await tx.$queryRawUnsafe(fs.readFileSync(import.meta.dirname + '/catalog.sql', 'utf8'));
  need(schema.encode === p.catalog);
  const migrations = await tx.$queryRawUnsafe(`SELECT migration_name, checksum,
    finished_at IS NOT NULL AND rolled_back_at IS NULL AS ok, applied_steps_count AS steps
    FROM "_prisma_migrations" ORDER BY migration_name COLLATE "C"`);
  need(migrations.length === 80 && migrations.every(r=>r.ok));
  const prefix = migrations.slice(0,79), last = migrations[79];
  const signatures = rows => hash(JSON.stringify(Object.fromEntries(rows.map(r => [r.migration_name,r.checksum]))));
  need(signatures(prefix) === '40681b682a262d8b8248cab49646899cb8a048b7dd0c07935d86037e26f00d89' && signatures(migrations) === p.ledger);
  need(last.migration_name === '20261228180000_wp19_finite_recovery' && last.checksum === p.ddl && last.steps === 1);
  // A partial recovery can have fewer receipts than admissions. No lookup infers an admission.
  const a = await tx.$queryRawUnsafe(`SELECT "producerCode",submission,plan,digest,payload
    FROM "Wp19RecoveryAdmission" ORDER BY submission COLLATE "C"`);
  need(a.length === (p.phase==='EMPTY'?0:24));
  need(a.every(r => r.plan === p.plan && hash(r.producerCode) === p.issuer));
  if (a.length) need(hash(JSON.stringify(a.map(v => [v.submission,v.plan,v.digest,v.payload]))) === p.admission);
  const rows = await tx.$queryRawUnsafe(`SELECT e.id,e."envelopeJson",e."recordHash",e."createdAt",
    e.state,e."keyDigest",e."payloadHash",r.id AS receipt,l."sourceRecordHash" AS projected,
    l.state AS disposition,l."leadId",l."privacyEvidenceCount" AS evidence,
    (SELECT count(*)::int FROM "PrivacyEvidenceReceipt" v WHERE v."businessInboxEventId"=e.id) AS notices,
    (SELECT count(*)::int FROM "PrivacyEvidenceReceipt" v WHERE v."businessInboxEventId"=e.id
      AND v."purposeCode"='SERVICE_REQUEST_FOLLOW_UP' AND v.decision='ACKNOWLEDGED') AS service,
    EXISTS (SELECT FROM "BusinessOutboxEvent" WHERE "sourceInboxEventId"=e.id) OR
    EXISTS (SELECT FROM "WorkflowEnrollment" WHERE "sourceReceiptId"=r.id) AS outbound
    FROM "BusinessInboxEvent" e LEFT JOIN "SecureLeadGatewayReceipt" r ON r."inboxEventId"=e.id
    LEFT JOIN "LeadProjectionLedger" l ON l."inboxEventId"=e.id
    WHERE e."envelopeJson"::jsonb #>> '{source,formCode}'='WP19RECOVERY'
    ORDER BY e."keyDigest" COLLATE "C"`);
  need(rows.length <= a.length && new Set(rows.map(v=>v.receipt)).size === rows.length);
  for (const v of rows) {
    const event = verifiedAcquisitionEvent(v);
    need(event && isWp19RecoverySource(event.source) && event.source.formVersion === p.plan);
    const item = a.find(r => r.submission === event.source.submissionId);
    need(item && v.receipt && !v.outbound && event.privacy.marketing.decision === 'NOT_COLLECTED');
    need(item.digest === v.keyDigest && v.keyDigest === event.idempotency.keyDigest
      && item.payload === v.payloadHash && v.payloadHash === event.idempotency.payloadHash);
    if (v.state === 'PROCESSED') {
      need(v.projected === v.recordHash && v.evidence === 1 && v.notices === 1 && v.service === 1);
      need((v.disposition === 'REVIEW_REQUIRED' && !v.leadId) ||
           (v.disposition === 'PROJECTED_NEW' && !!v.leadId));
    } else need(['AVAILABLE','LEASED'].includes(v.state) && !v.projected && !v.notices);
  }
  need(hash(JSON.stringify(rows.map(r=>[r.keyDigest,r.recordHash,r.receipt,r.state,r.disposition,r.leadId])))===p.preserved);
}
async function verify() {
  const p = readAdmission();
  const db = new PrismaClient({ log: [] });
  try {
    await db.$transaction(tx=>inspect(tx,p),{isolationLevel:'RepeatableRead',timeout:15000});
  } finally { await db.$disconnect(); }
}
verify().then(()=>{
  if (process.argv[2]==='verify') { console.log('WP19_PRIVATE_OK'); return; }
  need(process.argv.length===2);
  // PID 1 does not receive the default TERM disposition. No work is pending here.
  process.once('SIGTERM', () => process.exit(0));
  console.log('WP19_PRIVATE_READY');
  // Stay private without polling, timers or accepting any request. Runtime terminates on stdin EOF.
  process.stdin.resume();
  process.stdin.on('data',()=>{process.exitCode=78;process.stdin.destroy();});
}).catch(()=>{console.error('WP19_PRIVATE_DENIED');process.exitCode=78;});
