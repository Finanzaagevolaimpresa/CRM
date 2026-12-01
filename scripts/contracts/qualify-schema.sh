#!/usr/bin/env bash
set -euo pipefail
: "${DATABASE_URL:?}" "${CONTRACTS_SCHEMA_EVIDENCE:?}"
test "${APP_ENV:-}" = test
case "$DATABASE_URL" in postgresql://*@127.0.0.1:15579/fai_crm_test\?schema=public) ;; *) exit 2 ;; esac
connection="${DATABASE_URL%%\?*}"
query() { psql "$connection" -XAtq -v ON_ERROR_STOP=1 -c "$1"; }
test "$(query "SELECT current_database(),shobj_description(oid,'pg_database') FROM pg_database WHERE datname=current_database()")" = 'fai_crm_test|FAI_CRM_EPHEMERAL_TEST_ONLY_V1'
test "$(query "SELECT to_regclass('public._prisma_migrations') IS NULL")" = t
mkdir -p "$CONTRACTS_SCHEMA_EVIDENCE"
scratch="$(mktemp -d)"
git archive 7372dda416f08baab152cd6eaee1e861cf964517 prisma | tar -x -C "$scratch"
node node_modules/prisma/build/index.js migrate deploy --schema "$scratch/prisma/schema.prisma" > "$CONTRACTS_SCHEMA_EVIDENCE/prefix.log"
ledger() { query 'SELECT migration_name,checksum,finished_at FROM "_prisma_migrations" WHERE rolled_back_at IS NULL ORDER BY migration_name'; }
ledger > "$CONTRACTS_SCHEMA_EVIDENCE/prefix-ledger"
test "$(wc -l < "$CONTRACTS_SCHEMA_EVIDENCE/prefix-ledger")" -eq 78
query "INSERT INTO \"Lead\" (id,\"firstName\",\"lastName\",\"updatedAt\") VALUES ('contracts-schema-fixture','Sintetico','Preesistente',CURRENT_TIMESTAMP)"
legacy() { query "SELECT to_jsonb(l) FROM \"Lead\" l WHERE id='contracts-schema-fixture'"; }
legacy > "$CONTRACTS_SCHEMA_EVIDENCE/legacy-before.json"
sql=prisma/migrations/20261201160000_contract_signing_workspace/migration.sql
test "$(head -1 "$sql")" = 'BEGIN;'
test "$(tail -1 "$sql")" = 'COMMIT;'
sed '/^COMMIT;$/i SELECT 1/0;' "$sql" > "$scratch/injected.sql"
if psql "$connection" -X -v ON_ERROR_STOP=1 -v VERBOSITY=verbose -f "$scratch/injected.sql" > "$CONTRACTS_SCHEMA_EVIDENCE/rollback.log" 2>&1; then exit 1; else test "$?" -eq 3; fi
grep -q '22012' "$CONTRACTS_SCHEMA_EVIDENCE/rollback.log"
test "$(query "SELECT to_regclass('public.\"ContractWorkspace\"') IS NULL")" = t
ledger | cmp - "$CONTRACTS_SCHEMA_EVIDENCE/prefix-ledger"
legacy | cmp - "$CONTRACTS_SCHEMA_EVIDENCE/legacy-before.json"
node node_modules/prisma/build/index.js migrate deploy > "$CONTRACTS_SCHEMA_EVIDENCE/migrate.log"
ledger > "$CONTRACTS_SCHEMA_EVIDENCE/ledger"
test "$(wc -l < "$CONTRACTS_SCHEMA_EVIDENCE/ledger")" -eq 79
head -n 78 "$CONTRACTS_SCHEMA_EVIDENCE/ledger" | cmp - "$CONTRACTS_SCHEMA_EVIDENCE/prefix-ledger"
legacy | cmp - "$CONTRACTS_SCHEMA_EVIDENCE/legacy-before.json"
for table in ContractWorkspace ContractWorkspaceRevision ContractSigningInvitation ContractSigningMail ContractSigningEvidence; do
  test "$(query "SELECT count(*) FROM \"$table\"")" = 0
done
printf '{"synthetic":true,"prefix":78,"candidate":79,"injectedFailureRolledBack":true,"historicalLedgerUnchanged":true,"legacyLeadUnchanged":true,"newTablesEmpty":true,"providersActivated":false,"productionAdmitted":false}\n' > "$CONTRACTS_SCHEMA_EVIDENCE/result.json"
