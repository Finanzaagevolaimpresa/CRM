#!/usr/bin/env bash
set -euo pipefail
: "${DATABASE_URL:?}" "${CONTRACTS_SCHEMA_EVIDENCE:?}"
test "${APP_ENV:-}" = test
case "$DATABASE_URL" in postgresql://*@127.0.0.1:15579/fai_crm_test\?schema=public) ;; *) exit 2 ;; esac
connection="${DATABASE_URL%%\?*}"
query() { psql "$connection" -XAtq -v ON_ERROR_STOP=1 -c "$1"; }
test "$(query "SELECT shobj_description(oid,'pg_database') FROM pg_database WHERE datname=current_database()")" = FAI_CRM_EPHEMERAL_TEST_ONLY_V1
test "$(query 'SELECT count(*) FROM "_prisma_migrations" WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL')" = 79
test "$(query "SELECT to_regclass('public.\"ContractRemoteIntent\"') IS NULL")" = t
mkdir -p "$CONTRACTS_SCHEMA_EVIDENCE"
scratch="$(mktemp -d)"
sql=docs/proposals/contract-remote-intents.sql
sed '/^COMMIT;$/i SELECT 1/0;' "$sql" > "$scratch/injected.sql"
if psql "$connection" -X -v ON_ERROR_STOP=1 -f "$scratch/injected.sql" > "$CONTRACTS_SCHEMA_EVIDENCE/remote-rollback.log" 2>&1; then exit 1; else test "$?" -eq 3; fi
test "$(query "SELECT to_regclass('public.\"ContractRemoteIntent\"') IS NULL")" = t
psql "$connection" -X -v ON_ERROR_STOP=1 -f "$sql" > "$CONTRACTS_SCHEMA_EVIDENCE/remote-proposal.log"
test "$(query 'SELECT count(*) FROM "_prisma_migrations" WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL')" = 79
sha256sum "$sql" > "$CONTRACTS_SCHEMA_EVIDENCE/remote-proposal.sha256"
printf '{"proposalOnly":true,"isolatedDatabaseOnly":true,"ledger":79,"injectedFailureRolledBack":true,"productionMigration":false,"providerCalls":false}\n' > "$CONTRACTS_SCHEMA_EVIDENCE/remote-schema.json"
