#!/usr/bin/env bash
# Sourced only inside the existing isolated PR140 Docker qualification.
[[ "${BASH_SOURCE[0]}" != "$0" && "${CI:-}" == true && "${GITHUB_ACTIONS:-}" == true ]]
[[ "$(hostname)" != fai-crm-prod-02 && "${GITHUB_REPOSITORY:-}" == Finanzaagevolaimpresa/CRM ]]
declare -F stop_app start_app wait_healthy >/dev/null
[[ -d "$evidence" && "$candidate_id" == "$gate_c_id" && "$gate_r_id" != "$recovery_id" ]]
[[ "$head" != 0eb4c878bb70d3e377572fe46fc6567a6e1c538f ]]
[[ "$(docker inspect -f '{{.Image}}' "$app")" == "$candidate_id" ]]
export R05_EVIDENCE_DIR="$evidence"
export CALENDAR_RETURN_PRIVATE_FILE="$RUNNER_TEMP/$prefix-calendar-return-private.json"
export CALENDAR_RETURN_CANDIDATE_COMMIT="$head" CALENDAR_RETURN_CANDIDATE_TREE="$tree"
export CALENDAR_RETURN_CANDIDATE_IMAGE_ID="$candidate_id"
[[ ! -e "$CALENDAR_RETURN_PRIVATE_FILE" && ! -e "$CALENDAR_RETURN_PRIVATE_FILE.artifact.json" ]]

# Explicit alternative source build. Never reinterpret or fall back to a PR264 receipt.
verify_gate_pair
calendar_return_image="$gate_r_id"
[[ "$(docker image inspect -f '{{.Id}}' "$recovery_image")" == "$recovery_id" ]]
node --import tsx tests/personal-calendar/return-state.ts alternative

calendar_documents_digest() {
  docker exec -i "$app" node - <<'NODE'
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
const root = '/var/lib/fai-crm/documents', entries = []; let total = 0;
function visit(relative) {
  const absolute = path.join(root, relative), stat = fs.lstatSync(absolute);
  if (stat.isSymbolicLink()) throw Error('CALENDAR_RETURN_DOCUMENT_LINK_DENIED');
  if (stat.isDirectory()) {
    entries.push([relative, 'directory']);
    for (const name of fs.readdirSync(absolute).sort()) visit(path.posix.join(relative, name));
  } else {
    if (!stat.isFile() || stat.size > 64 * 1024 ** 2 || (total += stat.size) > 512 * 1024 ** 2) throw Error('CALENDAR_RETURN_DOCUMENT_SCOPE');
    entries.push([relative, 'file', stat.size, crypto.createHash('sha256').update(fs.readFileSync(absolute)).digest('hex')]);
  }
}
visit('');
process.stdout.write(crypto.createHash('sha256').update(JSON.stringify(entries)).digest('hex'));
NODE
}
calendar_return_documents="$(calendar_documents_digest)"
[[ "$calendar_return_documents" =~ ^[a-f0-9]{64}$ ]]
export CALENDAR_RETURN_DATABASE_ID="$pg_id" CALENDAR_RETURN_DATABASE_STARTED="$pg_started"

calendar_return_probe() {
  local phase="$1"
  [[ "$(docker inspect -f '{{.Id}}' "$pg")" == "$pg_id" ]]
  [[ "$(docker inspect -f '{{.State.StartedAt}}' "$pg")" == "$pg_started" ]]
  export CALENDAR_RETURN_DOCUMENT_SHA="$(calendar_documents_digest)"
  [[ "$CALENDAR_RETURN_DOCUMENT_SHA" == "$calendar_return_documents" ]]
  # Secrets are read only through this private pipe, checked in memory and never
  # written to the minimized proof or the uploaded artifact.
  docker inspect -f '{"imageId":{{json .Image}},"environment":{{json .Config.Env}}}' "$app" |
    node --import tsx tests/personal-calendar/return-state.ts probe "$phase"
}

# Separate from the earlier intentional-revocation scenario: this append-only
# synthetic receipt authorizes registry continuity, and both cookies stay live.
node --import tsx tests/personal-calendar/return-state.ts prepare
stop_app
start_app "$candidate_id" registry controlled internal enabled
wait_healthy
calendar_return_probe candidate-before
stop_app
start_app "$calendar_return_image" registry controlled internal enabled
wait_healthy
calendar_return_probe private-return
for request in 'GET /settings/integrations/google-calendar/callback' 'POST /api/integrations/website/leads/v2' 'POST /settings/account'; do
  read -r method path <<< "$request"
  [[ "$(curl --cacert "$tls_cert" --silent --max-time 10 -o /dev/null -w '%{http_code}' -X "$method" "$PRACTICE_READINESS_BROWSER_ORIGIN$path")" == 423 ]]
done
stop_app
start_app "$candidate_id" registry controlled internal enabled
wait_healthy
calendar_return_probe candidate-resumed
node --import tsx tests/personal-calendar/return-state.ts finish "$evidence/calendar-return-summary.json"
