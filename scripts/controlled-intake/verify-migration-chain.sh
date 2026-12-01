#!/usr/bin/env bash
set -euo pipefail
base="${1:-c49b18ccc4df713e212e8e4f2f05100638aee317}"
schema45="${2:-b8fbb9f7841d6f9639a93393909592432ab927ce}"
new_path='prisma/migrations/20260914090000_controlled_intake_four_channels_v1/migration.sql'
readiness_path='prisma/migrations/20260914130000_practice_engagement_readiness_v1/migration.sql'
perimeter_path='prisma/migrations/20260924100000_admin_client_read_perimeters_v1/migration.sql'
communications_path='prisma/migrations/20260927010000_approved_manual_communications_v1/migration.sql'

dossier_path='prisma/migrations/20260920090000_engagement_dossier_approval_delivery_v1/migration.sql'
[[ "$(git diff --name-only "$base"...HEAD -- prisma/migrations)" == "$new_path"$'\n'"$readiness_path"$'\n'"$dossier_path"$'\n'"$perimeter_path"$'\n'"$communications_path"$'\n'"prisma/migrations/20261015090000_selective_project_access_v1/migration.sql"$'\n'"prisma/migrations/20261017120000_ordinary_email_v1/migration.sql"$'\n'"prisma/migrations/20261017160000_admin_email_contexts_v1/migration.sql"$'\n'"prisma/migrations/20261017200000_record_update_notifications_v1/migration.sql"$'\n'"prisma/migrations/20261018000000_private_video_library_v1/migration.sql"$'\n'"prisma/migrations/20261018060000_record_update_email_drafts_v1/migration.sql"$'\n'"prisma/migrations/20261018140000_selective_lead_read_v1/migration.sql"$'\n'"prisma/migrations/20261018190000_selective_client_read_v1/migration.sql"$'\n'"prisma/migrations/20261018220000_selective_practice_read_v1/migration.sql"$'\n'"prisma/migrations/20261021080000_selective_client_documents_v1/migration.sql"$'\n'"prisma/migrations/20261021110000_selective_practice_documents_v1/migration.sql"$'\n'"prisma/migrations/20261021170000_selective_client_company_fields_v1/migration.sql"$'\n'"prisma/migrations/20261021220000_selective_client_person_fields_v1/migration.sql"$'\n'"prisma/migrations/20261022110000_selective_lead_edit_v1/migration.sql"$'\n'"prisma/migrations/20261022200000_technical_assignments_v1/migration.sql"$'\n'"prisma/migrations/20261023160000_admin_request_queue_v1/migration.sql"$'\n'"prisma/migrations/20261024090000_technical_work_items_v1/migration.sql"$'\n'"prisma/migrations/20261024160000_technical_document_upload_v1/migration.sql"$'\n'"prisma/migrations/20261024190000_technical_document_acquisition_v1/migration.sql"$'\n'"prisma/migrations/20261027010000_technical_private_items_v1/migration.sql"$'\n'"prisma/migrations/20261027220000_historical_lead_contact_v1/migration.sql"$'\n'"prisma/migrations/20261028180000_record_deadline_reminders_v1/migration.sql"$'\n'"prisma/migrations/20261029190000_admin_record_revisions_v1/migration.sql"$'\n'"prisma/migrations/20261030100000_admin_operational_lifecycle_v1/migration.sql"$'\n'"prisma/migrations/20261030190000_admin_residual_provenance_v1/migration.sql"$'\n'"prisma/migrations/20261101090000_ordinary_email_reconciliation_v1/migration.sql"$'\n'"prisma/migrations/20261108110000_shared_operational_updates_v1/migration.sql"$'\n'"prisma/migrations/20261125120000_lead_setter_workflow_v1/migration.sql"$'\n'"prisma/migrations/20261126120000_operational_flow_v1/migration.sql"$'\n'"prisma/migrations/20261201160000_contract_signing_workspace/migration.sql" ]]
[[ "$(git ls-tree -r --name-only "$base" -- prisma/migrations | sed -n '/\/migration.sql$/p' | wc -l | tr -d ' ')" == 44 ]]
[[ "$(git ls-tree -r --name-only "$schema45" -- prisma/migrations | sed -n '/\/migration.sql$/p' | wc -l | tr -d ' ')" == 45 ]]
[[ "$(find prisma/migrations -mindepth 2 -maxdepth 2 -name migration.sql | wc -l | tr -d ' ')" == 79 ]]
git diff --quiet "$base"...HEAD -- $(git ls-tree -r --name-only "$base" -- prisma/migrations)
git diff --quiet "$schema45" HEAD -- $(git ls-tree -r --name-only "$schema45" -- prisma/migrations)
grep -q '^model ControlledIntake {' prisma/schema.prisma
grep -q '^model ControlledIntakeDuplicateCandidate {' prisma/schema.prisma
grep -q '^model ControlledIntakeDuplicateDecision {' prisma/schema.prisma

node scripts/m4/verify-schema.mjs
