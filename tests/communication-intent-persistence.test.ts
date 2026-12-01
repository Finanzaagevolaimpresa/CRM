import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import test from 'node:test';
import {
  createCommunicationIntentV1,
  createDisabledCommunicationGateSnapshotV1,
} from '../src/lib/communication-backbone-contract';
import {
  CommunicationPersistenceError,
  createCommunicationPersistenceAuthorityV1,
} from '../src/lib/communication-intent-persistence';
import { isN15SyntheticAssignmentAdmitted, isN15SyntheticSelfClaimAdmitted } from '../src/lib/n15-synthetic-self-claim-admission';
import { canConsultN15Assignments } from '../src/lib/n15-assignment-consultation';
import { SYNTHETIC_COMMUNICATION_INTENT_INPUT_V1 } from './fixtures/n15-communication-intent-v1';
import { N15_BROWSER_IDENTITIES } from './n15-browser/fixture-identities';

test('N15 browser fixture recipients pass the real communication intent contract', () => {
  for (const identity of Object.values(N15_BROWSER_IDENTITIES)) {
    const intent = createCommunicationIntentV1({
      ...SYNTHETIC_COMMUNICATION_INTENT_INPUT_V1,
      source: { ...SYNTHETIC_COMMUNICATION_INTENT_INPUT_V1.source },
      recipient: {
        ...SYNTHETIC_COMMUNICATION_INTENT_INPUT_V1.recipient,
        entityId: identity.userId,
      },
      message: {
        ...SYNTHETIC_COMMUNICATION_INTENT_INPUT_V1.message,
        templateReference: { ...SYNTHETIC_COMMUNICATION_INTENT_INPUT_V1.message.templateReference },
      },
    });
    assert.equal(intent.recipient.entityId, identity.userId);
  }
});

test('N15 assignment consultation requires lead.read plus global or current-assignee access', () => {
  const session = (overrides: Record<string, unknown> = {}) => ({
    userId: '00000000-0000-4000-8000-000000150312', sessionId: 'session',
    expiresAt: 4_070_908_800, role: 'commerciale' as const, active: true,
    permissionOverrides: [], ...overrides,
  });
  assert.equal(canConsultN15Assignments(session(), { assignedToId: session().userId }), true);
  assert.equal(canConsultN15Assignments(session(), { assignedToId: null }), false);
  assert.equal(canConsultN15Assignments(session(), { assignedToId: '00000000-0000-4000-8000-000000150313' }), false);
  assert.equal(canConsultN15Assignments(session({ role: 'direzione' }), { assignedToId: null }), true);
  assert.equal(canConsultN15Assignments(session({
    permissionOverrides: [{ permission: 'lead.read', allowed: false }],
  }), { assignedToId: session().userId }), false);
});

test('N15 migration 44 is one additive transaction with three dedicated dormant records', () => {
  const allNames = readdirSync('prisma/migrations').filter((name) => /^\d/u.test(name)).sort();
  const names = allNames.filter((name) => ![
    '20260914090000_controlled_intake_four_channels_v1',
    '20260914130000_practice_engagement_readiness_v1',
    '20260920090000_engagement_dossier_approval_delivery_v1',
    '20260924100000_admin_client_read_perimeters_v1',
    '20260927010000_approved_manual_communications_v1',
    '20261015090000_selective_project_access_v1',
    '20261017120000_ordinary_email_v1',
    '20261017160000_admin_email_contexts_v1',
    '20261017200000_record_update_notifications_v1',
    '20261018000000_private_video_library_v1',
    '20261018060000_record_update_email_drafts_v1',
    '20261018140000_selective_lead_read_v1',
    '20261018190000_selective_client_read_v1',
    '20261018220000_selective_practice_read_v1',
    '20261021080000_selective_client_documents_v1',
    '20261021110000_selective_practice_documents_v1',
    '20261021170000_selective_client_company_fields_v1',
    '20261021220000_selective_client_person_fields_v1',
    '20261022110000_selective_lead_edit_v1',
    '20261022200000_technical_assignments_v1',
    '20261023160000_admin_request_queue_v1',
    '20261024090000_technical_work_items_v1',
    '20261024160000_technical_document_upload_v1',
    '20261024190000_technical_document_acquisition_v1',
    '20261027010000_technical_private_items_v1',
    '20261027220000_historical_lead_contact_v1',
    '20261028180000_record_deadline_reminders_v1',
    '20261029190000_admin_record_revisions_v1',
    '20261030100000_admin_operational_lifecycle_v1',
    '20261030190000_admin_residual_provenance_v1',
    '20261101090000_ordinary_email_reconciliation_v1',
    '20261108110000_shared_operational_updates_v1',
    '20261125120000_lead_setter_workflow_v1',
    '20261126120000_operational_flow_v1',
    '20261201160000_contract_signing_workspace',
  ].includes(name));
  assert.equal(names.length, 44);
  assert.equal(names.at(-1), '20260909120000_n15_dedicated_communication_persistence_v1');
  assert.equal(allNames.length, 79);
  assert.equal(allNames[47], '20260924100000_admin_client_read_perimeters_v1');
  const sql = readFileSync(`prisma/migrations/${names.at(-1)}/migration.sql`, 'utf8');
  assert.match(sql, /^--[^\n]*\nBEGIN;/u);
  assert.match(sql, /CREATE TABLE "CommunicationIntentRecord"/u);
  assert.match(sql, /CREATE TABLE "CommunicationHeldDecision"/u);
  assert.match(sql, /CREATE TABLE "CommunicationIntentAudit"/u);
  assert.match(sql, /COMMIT;\s*$/u);
  assert.doesNotMatch(sql, /^\s*(?:DROP|TRUNCATE|DELETE|UPDATE|INSERT)\b/imu);
  assert.doesNotMatch(sql, /BusinessInboxEvent|BusinessOutboxEvent|BusinessQueueAttempt|PracticeCommunication|AuditLog/u);
  assert.doesNotMatch(sql, /tenantId|recipientEndpoint|messageBody|provider|dispatch/iu);
});

test('N15 producer and clock require an explicit internal authority object', () => {
  const authority = createCommunicationPersistenceAuthorityV1({
    producerCode: 'N15_SYNTHETIC_FIXTURE',
    now: () => new Date('2026-09-09T12:00:00.000Z'),
  });
  assert.equal(authority.producerCode, 'N15_SYNTHETIC_FIXTURE');
  assert.equal(Object.isFrozen(authority), true);
  assert.throws(
    () => createCommunicationPersistenceAuthorityV1({ producerCode: 'caller supplied', now: () => new Date() }),
    (error: unknown) => error instanceof CommunicationPersistenceError && error.code === 'N15_AUTHORITY_INVALID',
  );
  assert.equal(createDisabledCommunicationGateSnapshotV1().decision, 'HELD');
});

test('N15 contract stays pure and persistence has only qualified synthetic assignment call-sites', () => {
  const contract = readFileSync('src/lib/communication-backbone-contract.ts', 'utf8');
  assert.doesNotMatch(contract, /@prisma\/client|communication-intent-persistence/u);
  const files = (directory: string): string[] => readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    const path = directory + '/' + entry.name;
    return entry.isDirectory() ? files(path) : entry.isFile() ? [path] : [];
  });
  const sources = ['src', 'scripts', 'prisma'].flatMap(files).filter((source) => source && /\.(?:c|m)?(?:j|t)sx?$/u.test(source)
    && source !== 'src/lib/communication-intent-persistence.ts'
    && source !== 'src/lib/communication-backbone-contract.ts');
  const allowed = new Set([
    'src/lib/n15-synthetic-self-claim.ts',
    'src/lib/n15-synthetic-assignment.ts',
    'src/lib/n15-assignment-consultation.ts',
    'src/lib/commercial-lead-inbox.ts',
  ]);
  for (const source of sources) {
    if (allowed.has(source)) continue;
    assert.doesNotMatch(
      readFileSync(source, 'utf8'),
      /recordCommunicationIntentHeldV1|communication-intent-persistence/u,
      source,
    );
  }
  assert.match(readFileSync('src/lib/commercial-lead-inbox.ts', 'utf8'),
    /input\.activityType === 'CLAIMED'[\s\S]*isN15SyntheticAssignmentAdmitted[\s\S]*recordN15SyntheticAssignment/u);
});

test('N15 manager-assignment admission is separate and default-off', () => {
  const admitted = {
    APP_ENV: 'test', NODE_ENV: 'test', RUN_DB_TESTS: '1',
    AI_ORCHESTRATOR_DB_TESTS_CONFIRMED: '1',
    AI_ORCHESTRATOR_DB_TEST_SENTINEL: 'FAI_CRM_EPHEMERAL_TEST_ONLY_V1',
    N15_SYNTHETIC_ASSIGNMENT_OPT_IN: 'N15_SYNTHETIC_ASSIGNMENT_V1',
    DATABASE_URL: 'postgresql://postgres:synthetic@127.0.0.1:5432/fai_crm_test?schema=n15_assignment',
  };
  assert.equal(isN15SyntheticAssignmentAdmitted({}), false);
  assert.equal(isN15SyntheticAssignmentAdmitted(admitted), true);
  assert.equal(isN15SyntheticAssignmentAdmitted({ ...admitted, APP_ENV: 'production' }), false);
  assert.equal(isN15SyntheticAssignmentAdmitted({ ...admitted, N15_SYNTHETIC_ASSIGNMENT_OPT_IN: 'true' }), false);
});

test('N15 assignment consultation remains server-authorized and explains terminal HELD', () => {
  const source = readFileSync('src/lib/n15-assignment-consultation.ts', 'utf8');
  const page = readFileSync('src/app/leads/[id]/page.tsx', 'utf8');
  const browser = readFileSync('tests/n15-browser/assignment.spec.ts', 'utf8');
  const provision = readFileSync('tests/n15-browser/provision.ts', 'utf8');
  const layout = readFileSync('src/app/layout.tsx', 'utf8');
  const readyMarker = readFileSync('src/components/interactive-ready-marker.tsx', 'utf8');
  const nextConfig = readFileSync('next.config.ts', 'utf8');
  const ci = readFileSync('.github/workflows/ci.yml', 'utf8');
  assert.match(source, /hasPermission\(session, 'lead\.read'\)[\s\S]*hasGlobalAccess\(session\)[\s\S]*lead\.assignedToId !== null/u);
  assert.match(source, /N15_ASSIGNMENT_CONSULTATION_DENIED/u);
  assert.match(source, /parseCommunicationPersistenceAggregateV1/u);
  assert.match(page, /isN15SyntheticAssignmentAdmitted\(\) && canConsultN15Assignments\(session, lead\)/u);
  assert.match(page, /HELD significa trattenuta: nessuna comunicazione è stata inviata o accodata/u);
  assert.match(browser, /managerVisible: true, assigneeVisible: true[\s\S]*foreignDirectAccessDenied: true/u);
  assert.match(browser, /n15-manager-assignment-held\.png[\s\S]*n15-assignee-held\.png/u);
  assert.match(browser, /ACTION_TIMEOUT[\s\S]*DASHBOARD_TIMEOUT[\s\S]*INVALID_LOGIN[\s\S]*SERVER_ERROR/u);
  assert.match(browser, /sessionCookiePresent:[\s\S]*liveSessionCount:[\s\S]*loginAuditCount:/u);
  assert.match(browser, /responseBody[\s\S]*originOrHostMismatch[\s\S]*missingOrUnknownAction[\s\S]*prismaError/u);
  assert.match(browser, /data-interactive-ready="true"[\s\S]*waitFor\(\{ state: 'attached', timeout: 15_000 \}\)/u);
  assert.match(layout, /InteractiveReadyMarker/u);
  assert.match(readyMarker, /useEffect[\s\S]*data-interactive-ready'[\s\S]*'true'/u);
  assert.match(nextConfig, /crossOrigin: 'anonymous'[\s\S]*allowedDevOrigins: \['127\.0\.0\.1'\]/u);
  assert.match(browser, /collectClientLoadEvents[\s\S]*SCRIPT_HTTP_ERROR[\s\S]*REQUEST_FAILED[\s\S]*PAGE_ERROR[\s\S]*DEV_ORIGIN_BLOCKED/u);
  assert.match(browser, /getByLabel\('Email'\)\.fill\(''\)[\s\S]*getByLabel\('Password'\)\.fill\(''\)[\s\S]*n15-login-failure-/u);
  assert.match(ci, /N15 synthetic assignment and authorized consultation[\s\S]*n15-assignment-browser-/u);
  assert.match(provision, /logoutInternalSession\(tx, commercialSession\.token\)[\s\S]*revokedAt: null/u);
  assert.match(ci, /::add-mask::\$PRIVILEGED_STEP_UP_SECRET[\s\S]*::add-mask::\$N15_BROWSER_PASSWORD/u);
  assert.match(ci, /kill -0 "\$app_pid"[\s\S]*EARLY_EXIT[\s\S]*HEALTH_TIMEOUT/u);
  assert.match(ci, /write-runtime-diagnostic\.mjs[\s\S]*runtime-diagnostic\.json/u);
});

test('N15 synthetic self-claim admission is explicit and fail-closed', () => {
  const admitted = {
    APP_ENV: 'test', NODE_ENV: 'test', RUN_DB_TESTS: '1',
    AI_ORCHESTRATOR_DB_TESTS_CONFIRMED: '1',
    AI_ORCHESTRATOR_DB_TEST_SENTINEL: 'FAI_CRM_EPHEMERAL_TEST_ONLY_V1',
    N15_SYNTHETIC_SELF_CLAIM_OPT_IN: 'N15_SYNTHETIC_SELF_CLAIM_V1',
    DATABASE_URL: 'postgresql://postgres:synthetic@127.0.0.1:5432/fai_crm_test?schema=n14_test',
  };
  assert.equal(isN15SyntheticSelfClaimAdmitted(admitted), true);
  assert.equal(isN15SyntheticSelfClaimAdmitted({}), false);
  for (const patch of [
    { APP_ENV: 'production' }, { APP_ENV: 'staging' }, { APP_ENV: 'unknown' },
    { NODE_ENV: 'production' }, { N15_SYNTHETIC_SELF_CLAIM_OPT_IN: 'true' },
  ]) assert.equal(isN15SyntheticSelfClaimAdmitted({ ...admitted, ...patch }), false);
  for (const patch of [
    { AI_ORCHESTRATOR_DB_TEST_SENTINEL: 'wrong' },
    { DATABASE_URL: 'postgresql://remote.invalid/fai_crm_test' },
    { DATABASE_URL: 'postgresql://127.0.0.1/another_database?schema=fai_crm_test' },
    { DATABASE_URL: undefined },
  ]) assert.throws(() => isN15SyntheticSelfClaimAdmitted({ ...admitted, ...patch }),
    /N15_SYNTHETIC_DATABASE_CONFIGURATION_INVALID/u);
});

test('N15 CI qualifies migration 44 without weakening historical 43 boundaries', () => {
  const ci = readFileSync('.github/workflows/ci.yml', 'utf8');
  const restore = readFileSync('scripts/n05/restore-drill.sh', 'utf8');
  const vnx03Guard = readFileSync('scripts/vnx03/verify-protected-scope.sh', 'utf8');
  assert.match(ci, /VNX-05 scoped consumer[\s\S]*?= "44"/u);
  assert.match(ci, /N05 same-image persistent key mounts[\s\S]*?= "44"/u);
  assert.match(ci, /VNX-03 authentic WPForms[\s\S]*?verify-protected-scope\.sh/u);
  assert.match(vnx03Guard, /== '44'/u);
  assert.match(vnx03Guard, /n15_migration='prisma\/migrations\/20260909120000_n15_dedicated_communication_persistence_v1\/migration\.sql'/u);
  assert.match(vnx03Guard, /git diff --diff-filter=A/u);
  assert.match(vnx03Guard, /--diff-filter=DMRTUXB/u);
  assert.match(ci, /EXPECTED_MIGRATION_COUNT=44[\s\S]*?EXPECTED_ROLLBACK_MIGRATION_COUNT="\$rollback_migration_count"/u);
  assert.match(restore, /EXPECTED_MIGRATION_COUNT" == "43" \|\| "\$EXPECTED_MIGRATION_COUNT" == "44"/u);
  assert.match(restore, /ROLLBACK_SOURCE_MIGRATION_COUNT_MISMATCH/u);
  assert.match(restore, /HISTORICAL_MIGRATION_CHANGED/u);
  assert.match(restore, /N15_NOT_DORMANT_BEFORE_ROLLBACK/u);
  assert.match(restore, /N15_NOT_DORMANT_AFTER_ROLLBACK/u);
  assert.match(restore, /database_reachable=true/u);
});
