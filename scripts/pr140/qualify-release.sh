#!/usr/bin/env bash
set -Eeuo pipefail
umask 077
[[ "${CI:-}" == true && "${GITHUB_ACTIONS:-}" == true ]] || { echo R05_CI_ONLY >&2; exit 1; }
[[ "$(hostname)" != fai-crm-prod-02 ]] || { echo R05_PRODUCTION_DENIED >&2; exit 1; }
[[ "${GITHUB_RUN_ID:-}" =~ ^[0-9]+$ && "${GITHUB_RUN_ATTEMPT:-}" =~ ^[0-9]+$ ]] || exit 1
root="$(git rev-parse --show-toplevel)"
cd "$root"
head="$(git rev-parse HEAD)"
tree="$(git rev-parse HEAD^{tree})"
# The compatible return must preserve schema74/75 provenance and schema76 shared operational history.
# Compose the historical base with exact readers AND the mandatory privacy delta.
# New residual writers are suspended server-side; this is not the old image.
node scripts/m4/verify-schema.mjs
git diff --exit-code "$head" -- $(git ls-tree -r --name-only "$head" -- prisma/migrations)
node scripts/vnx00a-build-context-guard.mjs
prefix="fai-crm-r05-$GITHUB_RUN_ID-$GITHUB_RUN_ATTEMPT"
evidence="$RUNNER_TEMP/$prefix-evidence"
source_candidate="$RUNNER_TEMP/$prefix-candidate"
source_recovery="$RUNNER_TEMP/$prefix-recovery"
for dir in "$evidence" "$source_candidate" "$source_recovery"; do [[ ! -e "$dir" ]] || exit 1; done
[[ -z "$(docker ps -aq --filter "name=^/$prefix-")" ]] || exit 1
if docker network inspect "$prefix" >/dev/null 2>&1; then exit 1; fi
if docker volume inspect "$prefix-documents" >/dev/null 2>&1; then exit 1; fi
mkdir -p "$evidence" "$source_candidate" "$source_recovery"
printf 'R05_EVIDENCE_DIR=%s\n' "$evidence" >> "$GITHUB_ENV"
node scripts/admin-residuals/compose-compatibility.mjs "$head" > "$evidence/compatibility-source.json"
node -e 'const a=require("node:assert/strict"),r=require(process.argv[1]);a.equal(r.protocol,"ADMIN_PRIVACY_COMPATIBILITY_SOURCE_V2");a.equal(r.mandatoryTechnicalCeilingRetained,true);a.equal(r.newResidualWritersSuspendedServerSide,true);a.equal(r.unmodifiedHistoricalRecovery,false);for(const k of ["driveReferenceReadersRetained","selectedInternalReadersRetained","googleFramePolicyRetained","driveWritersSuspendedServerSide","driveFolderReadersRetained","driveFolderWritersSuspendedServerSide","sharedOperationalReadersRetained","sharedOperationalWritersSuspendedServerSide"])a.equal(r[k],true,k)' "$evidence/compatibility-source.json"
recovery_head="$(node -p 'JSON.parse(require("fs").readFileSync(process.argv[1])).commit' "$evidence/compatibility-source.json")"
recovery_tree="$(node -p 'JSON.parse(require("fs").readFileSync(process.argv[1])).tree' "$evidence/compatibility-source.json")"
[[ "$recovery_head" =~ ^[a-f0-9]{40}$ && "$recovery_tree" =~ ^[a-f0-9]{40}$ && "$recovery_head" != "$head" ]]
[[ "$(git rev-parse "$recovery_head^{tree}")" == "$recovery_tree" ]]
git diff --exit-code "$head" "$recovery_head" -- prisma/migrations prisma/schema.prisma
git archive "$head" | tar -x -C "$source_candidate"
git archive "$recovery_head" | gzip -n > "$evidence/compatibility-source.tar.gz"
tar -xzf "$evidence/compatibility-source.tar.gz" -C "$source_recovery"
sha256sum "$evidence/compatibility-source.json" "$evidence/compatibility-source.tar.gz" > "$evidence/compatibility-source.sha256"
candidate_image="fai-crm:r05-candidate-$head"
recovery_image="fai-crm:r05-recovery-$recovery_head"
source scripts/pr140/build-gate-a.sh
docker build -f "$source_recovery/Dockerfile.prod.example" --build-arg SOURCE_COMMIT="$recovery_head" --build-arg SOURCE_TREE="$recovery_tree" -t "$recovery_image" "$source_recovery"
candidate_id="$(docker image inspect -f '{{.Id}}' "$candidate_image")"
recovery_id="$(docker image inspect -f '{{.Id}}' "$recovery_image")"
[[ "$(docker image inspect -f '{{index .Config.Labels "org.opencontainers.image.revision"}}' "$candidate_id")" == "$head" ]]
[[ "$(docker image inspect -f '{{index .Config.Labels "it.finanzaagevolaimpresa.source-tree"}}' "$candidate_id")" == "$tree" ]]
[[ "$(docker image inspect -f '{{index .Config.Labels "org.opencontainers.image.revision"}}' "$recovery_id")" == "$recovery_head" ]]
[[ "$(docker image inspect -f '{{index .Config.Labels "it.finanzaagevolaimpresa.source-tree"}}' "$recovery_id")" == "$recovery_tree" ]]
pg="$prefix-postgres"
app="$prefix-app"
pg_forwarder=''
app_forwarder=''
stop_app() {
  if [[ -n "$app_forwarder" ]]; then kill "$app_forwarder" 2>/dev/null || true; wait "$app_forwarder" 2>/dev/null || true; app_forwarder=''; fi
  docker rm -f "$app" >/dev/null 2>&1 || true
}
cleanup() {
  stop_app
  if [[ -n "$pg_forwarder" ]]; then kill "$pg_forwarder" 2>/dev/null || true; wait "$pg_forwarder" 2>/dev/null || true; fi
  docker rm -f "$pg" >/dev/null 2>&1 || true
  docker volume rm "$prefix-documents" >/dev/null 2>&1 || true
  docker network rm "$prefix" >/dev/null 2>&1 || true
}
docker network create --internal --label fai.synthetic=r05 "$prefix" >/dev/null
trap cleanup EXIT
docker volume create --label fai.synthetic=r05 "$prefix-documents" >/dev/null
db_password="$(openssl rand -hex 24)"
password="$(openssl rand -base64 36 | tr -d '\n')"
secret="$(openssl rand -hex 32)"
export PRIVILEGED_STEP_UP_SECRET="$(openssl rand -hex 32)" PRIVILEGED_STEP_UP_KEY_VERSION=1
printf '::add-mask::%s\n' "$PRIVILEGED_STEP_UP_SECRET"
tls_key="$RUNNER_TEMP/$prefix-tls.key"
tls_cert="$RUNNER_TEMP/$prefix-tls.crt"
[[ ! -e "$tls_key" && ! -e "$tls_cert" ]] || exit 1
openssl req -x509 -newkey rsa:2048 -nodes -sha256 -days 1 -keyout "$tls_key" -out "$tls_cert" \
  -subj /CN=127.0.0.1 -addext subjectAltName=IP:127.0.0.1 >/dev/null 2>&1
export NODE_EXTRA_CA_CERTS="$tls_cert"
export PR140_CI_CERT_SPKI="$(openssl x509 -in "$tls_cert" -pubkey -noout | openssl pkey -pubin -outform DER | openssl dgst -sha256 -binary | openssl base64 -A)"
printf '::add-mask::%s\n' "$db_password" "$password" "$secret"
docker run -d --name "$pg" --network "$prefix" --network-alias postgres --label fai.synthetic=r05 \
  -e POSTGRES_USER=postgres -e POSTGRES_PASSWORD="$db_password" -e POSTGRES_DB=fai_crm_test --pull=never "$gate_pg" >/dev/null
for attempt in $(seq 1 60); do
  # The temporary init server accepts Unix sockets before the final TCP listener exists.
  if docker exec "$pg" pg_isready -h 127.0.0.1 -U postgres -d fai_crm_test >/dev/null 2>&1; then break; fi
  sleep 1
done
docker exec "$pg" pg_isready -h 127.0.0.1 -U postgres -d fai_crm_test >/dev/null
docker exec "$pg" psql -U postgres -d fai_crm_test -v ON_ERROR_STOP=1 -c "COMMENT ON DATABASE fai_crm_test IS 'FAI_CRM_EPHEMERAL_TEST_ONLY_V1'" >/dev/null
bridge_ip() { docker inspect -f "{{with index .NetworkSettings.Networks \"$prefix\"}}{{.IPAddress}}{{end}}" "$1"; }
node scripts/pr140/ci-loopback-forwarder.mjs "$(bridge_ip "$pg")" 15432 5432 &
pg_forwarder=$!
sleep 1
kill -0 "$pg_forwarder"
export DATABASE_URL="postgresql://postgres:$db_password@127.0.0.1:15432/fai_crm_test?schema=public"
export APP_ENV=test NODE_ENV=development TZ=UTC RUN_DB_TESTS=1 AI_ORCHESTRATOR_DB_TESTS_CONFIRMED=1
export AI_ORCHESTRATOR_DB_TEST_SENTINEL=FAI_CRM_EPHEMERAL_TEST_ONLY_V1
export AUTH_SECRET="$secret" AUTH_COOKIE_NAME=fai_r05_synthetic_session
export PRACTICE_READINESS_BROWSER_PASSWORD="$password" PRACTICE_READINESS_BROWSER_CONFIRMED=1
export PRACTICE_READINESS_BROWSER_ORIGIN=https://127.0.0.1:13000
export PRACTICE_READINESS_BROWSER_EVIDENCE_DIR="$evidence/browser"
export PRACTICE_READINESS_PACKAGED=1
export INTERNAL_SESSION_MODE=registry PRIVILEGED_ACCESS_MODE=enforced
export LOCAL_DOCUMENT_STORAGE_ROOT="$RUNNER_TEMP/$prefix-m1-documents"
export R05_M1_RECOVERY_FIXTURE="$evidence/m1-fixture.json"
export R05_SELECTIVE_RECOVERY_FIXTURE="$evidence/selective-fixture.json"
export R05_CONTEXT_RECOVERY_FIXTURE="$evidence/context-fixture.json"
export R05_SHARED_RECOVERY_FIXTURE="$evidence/shared-fixture.json"
export R05_UPDATES_RECOVERY_FIXTURE="$evidence/updates-fixture.json"
export R05_VIDEO_RECOVERY_FIXTURE="$evidence/video-fixture.json"
export R05_LEAD_RECOVERY_FIXTURE="$evidence/lead-fixture.json"
export R05_CLIENT_RECOVERY_FIXTURE="$evidence/client-fixture.json"
export R05_PRACTICE_RECOVERY_FIXTURE="$evidence/practice-fixture.json"
export R05_TECHNICAL_RECOVERY_FIXTURE="$evidence/technical-fixture.json"
export R05_ADMIN_REQUEST_RECOVERY_FIXTURE="$evidence/admin-request-fixture.json"
export R05_UPLOAD_RECOVERY_FIXTURE="$evidence/upload-fixture.json"
export R05_REMINDER_RECOVERY_FIXTURE="$evidence/reminder-fixture.json"
export R05_ADMIN_RECORD_RECOVERY_FIXTURE="$evidence/admin-record-fixture.json"
export R05_HISTORICAL_RECOVERY_FIXTURE="$evidence/historical-fixture.json"
[[ ! -e "$LOCAL_DOCUMENT_STORAGE_ROOT" && ! -e "$R05_M1_RECOVERY_FIXTURE" ]] || exit 1
mkdir -p "$PRACTICE_READINESS_BROWSER_EVIDENCE_DIR"
npm run prisma:migrate:deploy
node --import tsx tests/pr140-release/state.ts actors
pg_id="$(docker inspect -f '{{.Id}}' "$pg")"
pg_started="$(docker inspect -f '{{.State.StartedAt}}' "$pg")"
start_app() {
  local image="$1" session_mode="$2" engagement_mode="$3" feature_mode="$4"
  local calendar_mode="${5:-disabled}" integrations=false
  local calendar_args=() database_options='?schema=public' document_mode=rw
  if [[ "$image" == "$gate_r_id" ]]; then
    [[ "$calendar_mode" == enabled && "$session_mode" == registry ]]
    database_options+='&options=-c%20role%3Dpg_read_all_data%20-c%20default_transaction_read_only%3Don'
    document_mode=ro
  fi
  if [[ "$calendar_mode" == enabled ]]; then
    [[ "${CI:-}" == true && "${GITHUB_ACTIONS:-}" == true && "$(hostname)" != fai-crm-prod-02 ]]
    integrations=true
    calendar_args=(-e GOOGLE_CALENDAR_PILOT_USER_ID=calendar-return-pilot-synthetic
      -e CALENDAR_SETTER_USER_ID=calendar-return-setter-synthetic
      -e GOOGLE_CALENDAR_OAUTH_CLIENT_ID=synthetic-calendar-return-client
      -e GOOGLE_CALENDAR_OAUTH_CLIENT_SECRET=synthetic-calendar-return-secret
      -e GOOGLE_CALENDAR_OAUTH_REDIRECT_URI="$PRACTICE_READINESS_BROWSER_ORIGIN/settings/integrations/google-calendar/callback"
      -e GOOGLE_CALENDAR_TOKEN_KEY=AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=)
  else [[ "$calendar_mode" == disabled ]]; fi
  docker run -d --name "$app" --network "$prefix" --label fai.synthetic=r05 \
    -v "$prefix-documents:/var/lib/fai-crm/documents:$document_mode" \
    -e LOCAL_DOCUMENT_STORAGE_ROOT=/var/lib/fai-crm/documents \
    -e DATABASE_URL="postgresql://postgres:$db_password@postgres:5432/fai_crm_test$database_options" \
    -e APP_ENV=production -e NODE_ENV=production -e AUTH_SECRET="$secret" -e AUTH_COOKIE_NAME="$AUTH_COOKIE_NAME" \
    -e APP_ORIGIN="$PRACTICE_READINESS_BROWSER_ORIGIN" -e INTERNAL_SESSION_MODE="$session_mode" \
    -e __NEXT_PRIVATE_ORIGIN=http://127.0.0.1:3000 \
    -e INTERNAL_ENGAGEMENT_MODE="$engagement_mode" -e PRACTICE_READINESS_MODE="$feature_mode" -e CONTROLLED_INTAKE_MODE="$feature_mode" \
    -e LOGIN_THROTTLE_MODE=disabled -e PRIVILEGED_ACCESS_MODE=enforced -e SECURITY_HEADERS_MODE=report-only \
    -e PRIVILEGED_STEP_UP_SECRET="$PRIVILEGED_STEP_UP_SECRET" -e PRIVILEGED_STEP_UP_KEY_VERSION=1 \
    -e COMMERCIAL_LEAD_INBOX_MODE=enforced -e WEBSITE_LEAD_MODE=disabled \
    -e GOOGLE_CALENDAR_INTEGRATION_MODE="$calendar_mode" "${calendar_args[@]}" -e WORKFLOW_NATIVE_PREPARATION_MODE=disabled \
    -e WORKFLOW_SERVICE_EXECUTION_MODE=disabled -e WORKFLOW_MARKETING_WITHDRAWAL_MODE=disabled \
    -e FEATURE_INTEGRATIONS_ENABLED="$integrations" -e FEATURE_AI_WORKER_ENABLED=false -e FEATURE_AI_DISPATCH_ENABLED=false \
    -e FEATURE_AI_EGRESS_ENABLED=false -e AI_EXTERNAL_PROVIDERS_ENABLED=false -e AI_ORCHESTRATOR_WORKER_ENABLED=0 -e AI_PROVIDER=mock \
    -e TZ=UTC "$image" >/dev/null
  node scripts/pr140/ci-loopback-forwarder.mjs "$(bridge_ip "$app")" 13000 3000 "$tls_key" "$tls_cert" &
  app_forwarder=$!
}
wait_healthy() {
  for attempt in $(seq 1 120); do
    if curl --cacert "$tls_cert" --fail --silent --max-time 2 "$PRACTICE_READINESS_BROWSER_ORIGIN/api/health" >/dev/null; then return 0; fi
    [[ "$(docker inspect -f '{{.State.Running}}' "$app")" == true ]] || { docker logs "$app" 2>&1 | tail -25; return 1; }
    sleep 1
  done
  docker logs "$app" 2>&1 | tail -25
  return 1
}
expect_startup_denied() {
  local marker="$1"
  for attempt in $(seq 1 60); do
    if curl --cacert "$tls_cert" --fail --silent --max-time 2 "$PRACTICE_READINESS_BROWSER_ORIGIN/api/health" >/dev/null; then echo R05_STARTUP_GATE_BYPASSED; return 1; fi
    if docker logs "$app" 2>&1 | grep -F "$marker" >/dev/null; then return 0; fi
    sleep 1
  done
  docker logs "$app" 2>&1 | tail -25
  return 1
}
run_browser() {
  local name="$1" config="$2" match="$3" expected="$4"
  PLAYWRIGHT_JSON_OUTPUT_NAME="$evidence/$name.json" npx playwright test --config "$config" "$match" --reporter=line,json > "$evidence/$name.log" 2>&1 || {
    tail -70 "$evidence/$name.log"
    docker logs "$app" 2>&1 | tail -40
    return 1
  }
  node - "$evidence/$name.json" "$expected" <<'NODE'
const fs = require('node:fs'), assert = require('node:assert/strict');
const result = JSON.parse(fs.readFileSync(process.argv[2]));
assert.equal(result.stats.expected, Number(process.argv[3]));
assert.equal(result.stats.unexpected, 0);
assert.equal(result.stats.skipped, 0);
assert.equal(result.errors.length, 0);
fs.writeFileSync(process.argv[2].replace('.json', '-summary.json'), JSON.stringify({ synthetic:true, pass:result.stats.expected, fail:0, skip:0 })+'\n');
NODE
}
start_app "$candidate_id" registry controlled internal
wait_healthy
docker exec "$app" node -e 'require("node:fs").writeFileSync("/var/lib/fai-crm/documents/r05-synthetic.txt","PR140 synthetic persistent document\n")'
document_before="$(docker exec "$app" sha256sum /var/lib/fai-crm/documents/r05-synthetic.txt | cut -d ' ' -f1)"
run_browser entry tests/pr140-release/playwright.config.ts entry.spec.ts 1
node --import tsx tests/pr140-release/state.ts admission > "$evidence/admission.json"
node --import tsx tests/practice-readiness-browser/provision.ts
# Transfer only newly created synthetic sources, before the M2 browser export reads them.
tar -C "$LOCAL_DOCUMENT_STORAGE_ROOT" -cf - . | docker exec -i "$app" tar -xpf - -C /var/lib/fai-crm/documents
run_browser candidate tests/practice-readiness-browser/playwright.config.ts readiness.spec.ts 4
# Enrol the existing synthetic authority/key before classification uses it.
node --import tsx tests/pr140-release/selective-state.ts
node --import tsx tests/pr140-release/state.ts m1-history "$R05_M1_RECOVERY_FIXTURE"
# Only the fresh, synthetic fixture directory is copied; extraction runs as app UID1001.
tar -C "$LOCAL_DOCUMENT_STORAGE_ROOT" -cf - . | docker exec -i "$app" tar -xpf - -C /var/lib/fai-crm/documents
run_browser candidate-m1 tests/pr140-release/playwright.config.ts m1-recovery.spec.ts 2
node --import tsx tests/m4/release-state.ts
node --import tsx tests/pr140-release/lead-state.ts
PRIVILEGED_ACCESS_MODE=enforced node --import tsx tests/pr140-release/client-state.ts
PRIVILEGED_ACCESS_MODE=enforced node --import tsx tests/pr140-release/practice-state.ts
tar -C "$LOCAL_DOCUMENT_STORAGE_ROOT" -cf - . | docker exec -i "$app" tar -xpf - -C /var/lib/fai-crm/documents
export R05_SELECTIVE_PHASE=candidate
run_browser candidate-selective tests/pr140-release/playwright.config.ts selective-recovery.spec.ts 1
run_browser candidate-leads tests/pr140-release/playwright.config.ts lead-recovery.spec.ts 2
run_browser candidate-clients tests/pr140-release/playwright.config.ts client-recovery.spec.ts 1
run_browser candidate-practices tests/pr140-release/playwright.config.ts practice-recovery.spec.ts 1
export R05_ORDINARY_RECOVERY_FIXTURE="$evidence/ordinary-recovery-fixture.json"
node --import tsx tests/pr140-release/ordinary-state.ts
node --import tsx tests/pr140-release/context-state.ts
node --import tsx tests/pr140-release/updates-state.ts
node --import tsx tests/pr140-release/video-state.ts
node --import tsx tests/pr140-release/technical-state.ts
node --import tsx tests/pr140-release/admin-request-state.ts
node --import tsx tests/pr140-release/upload-state.ts
node --import tsx tests/pr140-release/historical-state.ts
node --import tsx tests/pr140-release/reminder-state.ts
node --import tsx tests/pr140-release/admin-record-state.ts
node --import tsx tests/pr140-release/shared-state.ts
tar -C "$LOCAL_DOCUMENT_STORAGE_ROOT" -cf - . | docker exec -i "$app" tar -xpf - -C /var/lib/fai-crm/documents
run_browser candidate-context tests/pr140-release/playwright.config.ts context-recovery.spec.ts 1
run_browser candidate-updates tests/pr140-release/playwright.config.ts updates-recovery.spec.ts 1
run_browser candidate-videos tests/pr140-release/playwright.config.ts video-recovery.spec.ts 1
run_browser candidate-technical tests/pr140-release/playwright.config.ts technical-recovery.spec.ts 1
run_browser candidate-technical-privacy tests/pr140-release/playwright.config.ts technical-confidentiality-recovery.spec.ts 1
run_browser candidate-admin-requests tests/pr140-release/playwright.config.ts admin-request-recovery.spec.ts 1
run_browser candidate-uploads tests/pr140-release/playwright.config.ts upload-recovery.spec.ts 1
run_browser candidate-historical tests/pr140-release/playwright.config.ts historical-recovery.spec.ts 1
run_browser candidate-reminders tests/pr140-release/playwright.config.ts reminder-recovery.spec.ts 1
run_browser candidate-admin-records tests/pr140-release/playwright.config.ts admin-record-recovery.spec.ts 1
run_browser candidate-ordinary-recovery tests/pr140-release/playwright.config.ts ordinary-recovery.spec.ts 1
run_browser candidate-shared-recovery tests/pr140-release/playwright.config.ts shared-recovery.spec.ts 1
node --import tsx tests/pr140-release/state.ts footprint "$evidence/before-recovery.json"
node --import tsx tests/pr140-release/state.ts epochs "$evidence/before-recovery-epochs.json"
# Explicit synthetic application failure; PostgreSQL and documents remain running/intact.
stop_app
start_app "$candidate_id" invalid controlled internal
expect_startup_denied 'Internal session mode is not configured canonically'
stop_app
# Prove that recovery cannot silently resurrect pre-fault registry sessions.
start_app "$recovery_id" registry controlled internal
expect_startup_denied INTERNAL_SESSION_REGISTRY_ACTIVATION_BLOCKED
stop_app
node --import tsx tests/pr140-release/state.ts revoke-sessions > "$evidence/session-revocation.json"
start_app "$recovery_id" registry controlled internal
wait_healthy
[[ "$(docker inspect -f '{{.Image}}' "$app")" == "$recovery_id" ]]
node --import tsx tests/pr140-release/state.ts epochs "$evidence/after-recovery-epochs.json"
cmp "$evidence/before-recovery-epochs.json" "$evidence/after-recovery-epochs.json"
run_browser recovery tests/pr140-release/playwright.config.ts '/recovery.spec.ts$' 1
run_browser recovery-m1 tests/pr140-release/playwright.config.ts m1-recovery.spec.ts 2
export R05_SELECTIVE_PHASE=restart
run_browser restart-selective tests/pr140-release/playwright.config.ts selective-recovery.spec.ts 1
run_browser restart-leads tests/pr140-release/playwright.config.ts lead-recovery.spec.ts 2
run_browser restart-clients tests/pr140-release/playwright.config.ts client-recovery.spec.ts 1
run_browser restart-practices tests/pr140-release/playwright.config.ts practice-recovery.spec.ts 1
run_browser restart-context tests/pr140-release/playwright.config.ts context-recovery.spec.ts 1
run_browser restart-updates tests/pr140-release/playwright.config.ts updates-recovery.spec.ts 1
run_browser restart-videos tests/pr140-release/playwright.config.ts video-recovery.spec.ts 1
run_browser restart-technical tests/pr140-release/playwright.config.ts technical-recovery.spec.ts 1
run_browser restart-technical-privacy tests/pr140-release/playwright.config.ts technical-confidentiality-recovery.spec.ts 1
run_browser restart-admin-requests tests/pr140-release/playwright.config.ts admin-request-recovery.spec.ts 1
run_browser restart-uploads tests/pr140-release/playwright.config.ts upload-recovery.spec.ts 1
run_browser restart-historical tests/pr140-release/playwright.config.ts historical-recovery.spec.ts 1
run_browser restart-reminders tests/pr140-release/playwright.config.ts reminder-recovery.spec.ts 1
run_browser restart-admin-records tests/pr140-release/playwright.config.ts admin-record-recovery.spec.ts 1
run_browser restart-ordinary-recovery tests/pr140-release/playwright.config.ts ordinary-recovery.spec.ts 1
run_browser restart-shared-recovery tests/pr140-release/playwright.config.ts shared-recovery.spec.ts 1
node --import tsx tests/pr140-release/state.ts footprint "$evidence/after-recovery.json"
cmp "$evidence/before-recovery.json" "$evidence/after-recovery.json"
[[ "$(docker exec "$app" sha256sum /var/lib/fai-crm/documents/r05-synthetic.txt | cut -d ' ' -f1)" == "$document_before" ]]
[[ "$(docker inspect -f '{{.Id}}' "$pg")" == "$pg_id" ]]
[[ "$(docker inspect -f '{{.State.StartedAt}}' "$pg")" == "$pg_started" ]]
# Qualify resuming the candidate after the same explicit session gate.
node --import tsx tests/pr140-release/state.ts epochs "$evidence/before-resume-epochs.json"
stop_app
node --import tsx tests/pr140-release/state.ts revoke-sessions > "$evidence/resume-session-revocation.json"
start_app "$candidate_id" registry controlled internal
wait_healthy
[[ "$(docker inspect -f '{{.Image}}' "$app")" == "$candidate_id" ]]
node --import tsx tests/pr140-release/state.ts epochs "$evidence/after-resume-epochs.json"
cmp "$evidence/before-resume-epochs.json" "$evidence/after-resume-epochs.json"
run_browser resume-m1 tests/pr140-release/playwright.config.ts m1-recovery.spec.ts 2
run_browser resume-m2 tests/pr140-release/playwright.config.ts m2-resume.spec.ts 1
export R05_SELECTIVE_PHASE=resume
run_browser resume-selective tests/pr140-release/playwright.config.ts selective-recovery.spec.ts 1
run_browser resume-leads tests/pr140-release/playwright.config.ts lead-recovery.spec.ts 2
run_browser resume-clients tests/pr140-release/playwright.config.ts client-recovery.spec.ts 1
run_browser resume-practices tests/pr140-release/playwright.config.ts practice-recovery.spec.ts 1
run_browser resume-context tests/pr140-release/playwright.config.ts context-recovery.spec.ts 1
run_browser resume-updates tests/pr140-release/playwright.config.ts updates-recovery.spec.ts 1
run_browser resume-videos tests/pr140-release/playwright.config.ts video-recovery.spec.ts 1
run_browser resume-technical tests/pr140-release/playwright.config.ts technical-recovery.spec.ts 1
run_browser resume-technical-privacy tests/pr140-release/playwright.config.ts technical-confidentiality-recovery.spec.ts 1
run_browser resume-admin-requests tests/pr140-release/playwright.config.ts admin-request-recovery.spec.ts 1
run_browser resume-uploads tests/pr140-release/playwright.config.ts upload-recovery.spec.ts 1
run_browser resume-historical tests/pr140-release/playwright.config.ts historical-recovery.spec.ts 1
run_browser resume-reminders tests/pr140-release/playwright.config.ts reminder-recovery.spec.ts 1
run_browser resume-admin-records tests/pr140-release/playwright.config.ts admin-record-recovery.spec.ts 1
run_browser resume-ordinary-recovery tests/pr140-release/playwright.config.ts ordinary-recovery.spec.ts 1
run_browser resume-shared-recovery tests/pr140-release/playwright.config.ts shared-recovery.spec.ts 1
node --import tsx tests/pr140-release/state.ts footprint "$evidence/after-resume.json"
cmp "$evidence/before-recovery.json" "$evidence/after-resume.json"
[[ "$(docker inspect -f '{{.State.StartedAt}}' "$pg")" == "$pg_started" ]]
# A distinct cycle with live sessions, followed by the finite WP19 batch on fresh isolated storage.
source scripts/calendar-perimeter/qualify-return.sh
stop_app
python3 -B tests/wp19/return_ci.py

docker save "$candidate_image" "$recovery_image" | gzip -1 > "$evidence/release-images.tar.gz"
bundle_sha="$(sha256sum "$evidence/release-images.tar.gz" | cut -d ' ' -f1)"
printf '{"protocol":"PR140_RELEASE_R05","status":"CI_SCHEMA79_CONTRACTS_BASE_COMPATIBLE_RETURN_PASS","synthetic":true,"candidateCommit":"%s","candidateTree":"%s","candidateImageId":"%s","recoveryCommit":"%s","recoveryTree":"%s","recoveryImageId":"%s","imageArchiveSha256":"%s","schema":79,"practiceReadGrantsPreserved":true,"recoveryEnforcesPracticePerimeters":true,"clientReadGrantsPreserved":true,"recoveryEnforcesClientPerimeters":true,"m1HistoryAndDocumentAccessVerified":true,"legacyRecoveryAdmitted":false,"databaseNotRestarted":true,"documentSha256":"%s","footprintUnchanged":true,"failedCandidateDetected":true,"liveSessionRestartDenied":true,"explicitSyntheticRevocationRequired":true,"resumeQualified":true,"databaseRestoreQualified":false,"m4HistoryPreserved":true,"m4AvailableDuringM1Return":true,"selectivePerimetersPreserved":true,"sameCandidateRestartOnly":false,"schema74CompatibilityReadersQualified":true,"schema75EffectiveReceiptReadersQualified":true,"schema76SharedHistoryContactsAndReadReceiptsPreserved":true,"sharedWritersSuspendedDuringCompatibleReturn":true,"smtpRecoveryEditorSuspendedDuringReturn":true,"originalUncertainReceiptPreserved":true,"newResidualEditorsSuspendedDuringReturn":true,"mandatoryTechnicalCeilingPreservedDuringReturn":true,"newResidualWritersSuspendedServerSide":true,"unmodifiedHistoricalRecovery":false,"accountCreationUsesStoredProfiles":true,"privateVersionBytesAndIsolationPreserved":true,"correctedFormalizationAndOriginalEvidencePreserved":true,"explicitRoleProfilePermissionsPreserved":true,"ordinaryAttemptsCursorsConflictsPreserved":true,"contextMessagesFilesParticipantsPreserved":true,"selectedUpdateRulesWorkReadStateAndEpochsPreserved":true,"privateVideoFilesHistoryAudienceQuotaAndRevocationPreserved":true,"derivedEmailProvenanceDraftsUnsavedWorkAndRevocationsPreserved":true,"selectiveLeadFieldsHistoryReceiptsEpochsAndRevocationPreserved":true,"selectiveLeadEditAuthorityCapabilitiesCommandsReceiptsAndRevocationPreserved":true,"selectiveClientFieldsHistoryReceiptsEpochsAndRevocationPreserved":true,"selectedCompanyFieldsGenerationsAndRevocationPreserved":true,"selectedPersonMembershipFieldsGenerationsAndRevocationPreserved":true,"selectedDocumentVersionsBytesEpochsViewDownloadAndRevocationPreserved":true,"selectivePracticeFieldsHistoryReceiptsEpochsAndRevocationPreserved":true,"technicalAssignmentsHistoryExactWorkDocumentsAndRevocationsPreserved":true,"selectedTechnicalItemsGenerationsCommandsAndRevocationsPreserved":true,"adminRequestEventsAuditExactDraftsAndOriginRevocationsPreserved":true,"privateUploadFilesQuotaReceiptsReviewAndRevocationsPreserved":true,"privateCanonicalAcquisitionsProvenanceBytesAndDenialsPreserved":true,"privateItemsMarkersOriginsAuditAndExactAssignmentsPreserved":true,"historicalContactConversionAuditAndSlaPreserved":true,"historicalOwnerIsolationPreserved":true,"reminderInstantsReadReceiptsCancellationAndCurrentSourceDenialPreserved":true,"adminCorrectionsRestoreHistoryAndClosedReceiptsPreserved":true,"operationalHoldsRestoreHistoryAndClosedReceiptsPreserved":true,"privateDocumentMetadataCorrectionsAndClosedReceiptsPreserved":true,"productionAdmitted":false}\n' \
 "$head" "$tree" "$candidate_id" "$recovery_head" "$recovery_tree" "$recovery_id" "$bundle_sha" "$document_before" > "$evidence/release-receipt.json"
cat "$evidence/release-receipt.json"

# Operational WP19 assembly is a distinct, additive qualification of this same Git revision.
python3 -B scripts/pr140/gate_b.py
