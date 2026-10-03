# SQL consolidation map (historical, 2026-09-17)

> Kept for the record. On 2026-09-18 the baseline plus 0053–0054 became `supabase/schema/` (same eleven domains, files renamed `01_…`–`11_…`, supabase/SCHEMA.md) and the legacy migrations were removed from the tree; both are archived under the git tag `legacy-sql-0001-0054`. Read `0002_core_identity_audit_and_notifications` below as `02_core`, and so on.

How the 52 legacy migrations (`supabase/migrations/`, production's history) were represented in the 11 canonical baseline files (`supabase/baseline/`). Generated from the final catalogue of the legacy chain: every table, view, function, trigger, policy, index and type that survives is placed in exactly one baseline file; the objects listed under *retired* were removed on purpose (docs/SQL_REWORK_CHANGELOG.md §C). The counts are objects the migration created, replaced or altered.

The baseline is not a copy of the history: patch-on-patch chains (`create → drop → create v2 → alter → create final`) appear once, in their final form. `scripts/compare-database-schemas.ts` proves the two paths produce the same catalogue; `scripts/golden-dataset.ts` proves the same money.

| Legacy migration | Objects touched | Baseline file(s) | Retired |
|---|---:|---|---|
| `0001_extensions_and_types` | 34 | 0001_extensions_and_types (31), 0002_core_identity_audit_and_notifications (1) | — |
| `0002_identity` | 14 | 0002_core_identity_audit_and_notifications (9) | invitations, invitations_pending |
| `0003_auth_helpers` | 7 | 0002_core_identity_audit_and_notifications (5) | require_member, workspace_ids |
| `0004_billing` | 13 | 0003_billing (11) | — |
| `0005_payments` | 20 | 0003_billing (1), 0005_payments (14), 0009_read_models (2) | — |
| `0006_attachments` | 7 | 0008_attachments_and_storage (6) | — |
| `0007_weekly_reports` | 13 | 0007_weekly_reports_and_social (7) | weekly_report_blocks_report, weekly_report_version_blocks_version |
| `0008_finance` | 34 | 0004_finance_ledger (27), 0005_payments (1), 0009_read_models (4) | — |
| `0009_expectations_and_closures` | 8 | 0004_finance_ledger (7) | — |
| `0010_social_and_notifications` | 11 | 0002_core_identity_audit_and_notifications (4), 0007_weekly_reports_and_social (5) | reactions_subject |
| `0011_audit_and_exports` | 10 | 0002_core_identity_audit_and_notifications (6), 0008_attachments_and_storage (3) | — |
| `0012_functions_billing` | 9 | 0002_core_identity_audit_and_notifications (2), 0003_billing (7) | — |
| `0013_functions_funding` | 7 | 0004_finance_ledger (7) | — |
| `0014_functions_payments` | 4 | 0005_payments (4) | — |
| `0015_functions_finance` | 6 | 0004_finance_ledger (6) | — |
| `0016_functions_reports` | 5 | 0007_weekly_reports_and_social (5) | — |
| `0017_functions_analytics_and_closures` | 6 | 0002_core_identity_audit_and_notifications (2), 0004_finance_ledger (3), 0009_read_models (1) | — |
| `0018_functions_setup` | 3 | 0002_core_identity_audit_and_notifications (1) | create_invitation, redeem_invitation |
| `0019_client_views` | 7 | 0009_read_models (7) | — |
| `0020_rls` | 20 | 0007_weekly_reports_and_social (1), 0010_security (16), 0011_operations (2) | — |
| `0021_functions_attachments` | 3 | 0008_attachments_and_storage (3) | — |
| `0022_cron` | 1 | 0001_extensions_and_types (1) | — |
| `0023_functions_invitations` | 3 | — | inspect_invitation, list_invitations, redeem_invitation |
| `0024_functions_analytics` | 4 | 0009_read_models (4) | — |
| `0025_functions_members` | 1 | 0002_core_identity_audit_and_notifications (1) | — |
| `0026_confirmation_types` | 0 | — | — |
| `0027_payment_confirmations` | 15 | 0001_extensions_and_types (1), 0006_confirmations (11) | — |
| `0028_functions_confirmations` | 5 | 0006_confirmations (4) | confirmation_statement |
| `0029_confirmations_rls` | 13 | 0006_confirmations (6), 0009_read_models (1), 0010_security (6) | — |
| `0030_production_hardening` | 18 | 0003_billing (4), 0005_payments (1), 0006_confirmations (7), 0009_read_models (4) | — |
| `0031_anon_cannot_call_rpcs` | 0 | — | — |
| `0032_invitations_self_service` | 1 | — | redeem_invitation |
| `0033_app_helpers_are_internal` | 2 | 0010_security (2) | — |
| `0034_rls_and_index_performance` | 13 | 0010_security (12) | — |
| `0035_financial_integrity` | 28 | 0002_core_identity_audit_and_notifications (1), 0004_finance_ledger (10), 0005_payments (12), 0006_confirmations (2), 0009_read_models (2) | assert_month_open_at |
| `0036_client_isolation_and_billing` | 30 | 0002_core_identity_audit_and_notifications (2), 0003_billing (6), 0006_confirmations (2), 0007_weekly_reports_and_social (3), 0008_attachments_and_storage (1), 0009_read_models (13) | create_invitation, invitations, redeem_invitation |
| `0037_attachments_and_notes` | 6 | 0007_weekly_reports_and_social (1), 0008_attachments_and_storage (4), 0009_read_models (1) | — |
| `0038_debt_per_period_and_reallocation_confirmations` | 11 | 0002_core_identity_audit_and_notifications (1), 0004_finance_ledger (2), 0005_payments (1), 0006_confirmations (2), 0009_read_models (5) | — |
| `0039_public_cannot_call_rpcs` | 0 | — | — |
| `0040_covered_is_capped_per_week` | 2 | 0009_read_models (2) | — |
| `0041_historical_date_precision` | 6 | 0005_payments (4), 0009_read_models (2) | — |
| `0042_private_receipts_stay_private` | 1 | 0008_attachments_and_storage (1) | — |
| `0043_qa_closure` | 3 | 0005_payments (2) | — |
| `0044_due_when_ended_and_history_settlement` | 3 | 0005_payments (2), 0009_read_models (1) | — |
| `0045_proposal_notification_types` | 0 | — | — |
| `0046_payment_proposals` | 10 | 0005_payments (1), 0010_security (2) | accept_payment_proposal, cancel_payment_proposal, client_payment_proposals, payment_proposals, payment_proposals_open_idx, propose_payment, reject_payment_proposal |
| `0047_started_weeks_exist_for_the_client` | 4 | 0003_billing (1), 0009_read_models (3) | — |
| `0048_upload_tickets_and_link_sharing` | 50 | 0001_extensions_and_types (1), 0002_core_identity_audit_and_notifications (8), 0003_billing (2), 0005_payments (1), 0006_confirmations (5), 0007_weekly_reports_and_social (9), 0008_attachments_and_storage (13), 0009_read_models (1), 0010_security (3) | accept_payment_proposal, client_payment_proposals, current_operational_mode, payment_proposals, payment_proposals_one_open_per_identity, proposal_identity |
| `0049_web_push_subscriptions` | 3 | 0002_core_identity_audit_and_notifications (2), 0010_security (1) | — |
| `0050_v1_lockdown_and_locks` | 11 | 0002_core_identity_audit_and_notifications (3), 0005_payments (5), 0009_read_models (3) | — |
| `0051_confirmation_dies_with_the_money` | 9 | 0005_payments (1), 0006_confirmations (8) | — |
| `0052_converge_to_baseline` | 47 | 0002_core_identity_audit_and_notifications (3), 0003_billing (3), 0004_finance_ledger (2), 0005_payments (2), 0006_confirmations (1), 0009_read_models (14), 0010_security (21) | — |

## Baseline files

| File | Holds |
|---|---|
| `0001_extensions_and_types` | extensions (pgcrypto, citext, btree_gist, unaccent), 30 enums, the `money_minor` and `currency_code` domains, schema `app` (32 objects) |
| `0002_core_identity_audit_and_notifications` | workspaces, profiles, memberships, app_settings, operational_mode, idempotency_keys, rate_limit_counters, job_runs, audit_events, notifications, push_subscriptions; the auth helpers (`is_owner`, `owner_workspaces`, …), `log_audit`, the operational-mode guard, idempotency, `setup_workspace`, push registration, notification jobs, `mark_viewed` (83 objects) |
| `0003_billing` | agreements, agreement_rates, agreement_pauses, payment_methods, billing_periods; `rate_on`, `week_is_paused`, `billing_status`, `ensure_billing_periods`, rates and pauses, `void_billing_period`, `can_read_agreement` (63 objects) |
| `0004_finance_ledger` | accounts, income_sources, expense_categories, income_expectations, recurring_income_rules, finance_transactions, finance_entries, funding_lots, source_allocations, monthly_closures (+events); entries, lots, FIFO consumption, integrity triggers, `record_income/expense/transfer`, `reconcile_account`, `void_finance_transaction`, `close_month`/`reopen_month`/checklist (137 objects) |
| `0005_payments` | payments, payment_allocations; `period_allocated`, `payment_allocated/refunded/available`, `lock_payment_periods`, status triggers and limits, `record_payment` (+core), `reallocate_payment`, `record_refund`, `void_payment`, `plan_payment_allocation`, historical import and `settle_history` (61 objects) |
| `0006_confirmations` | payment_confirmation_requests (+lines), payment_confirmations; immutability guards, statement v2, `confirmation_status`, `confirmation_matches_allocations`, `confirmation_payment_changed`, request/confirm/revoke, the read models, `pending_confirmations_for_client` (59 objects) |
| `0007_weekly_reports_and_social` | weekly_reports, blocks, versions, version blocks, comments, reactions; immutability guards, `report_content_hash`, `can_read_version`, ensure/save/publish/withdraw, `delete_comment` (79 objects) |
| `0008_attachments_and_storage` | attachments, attachment_versions, attachment_links, storage_uploads, exports; `consume_upload_ticket`, `register_upload`, register/link/unlink/delete/restore/share, readable/entity/archived attachments (57 objects) |
| `0009_read_models` | the 16 views (`account_balances`, `billing_period_balances`, `client_*`, `confirmed_billing_periods`, funding views) and the summaries: `month_summary`, `coverage_summary`, `monthly_series`, `expenses_by_category`, `income_by_source`, `agreement_health` (25 objects) |
| `0010_security` | RLS enabled on every table, the 61 policies, every grant for anon / authenticated / service_role, execute grants on the API functions (102 objects) |
| `0011_operations` | `app.schema_version()`, the preflight helpers, the pg_cron schedule (2 objects) |
| `scripts/db-bootstrap.ts` | `schema_migrations` (the ledger; created by the bootstrap before anything else) (1 objects) |

## Retired objects

Removed from the baseline and dropped from production by `0052_converge_to_baseline` (docs/SQL_REWORK_CHANGELOG.md §C for the evidence):

- constraint: `invitations invitations_pkey`
- constraint: `invitations invitations_token_hash_key`
- constraint: `payment_proposals payment_proposals_pkey`
- fk constraint: `invitations invitations_agreement_id_fkey`
- fk constraint: `invitations invitations_created_by_fkey`
- fk constraint: `invitations invitations_used_by_fkey`
- fk constraint: `invitations invitations_workspace_id_fkey`
- fk constraint: `payment_proposals payment_proposals_agreement_id_fkey`
- fk constraint: `payment_proposals payment_proposals_confirmation_id_fkey`
- fk constraint: `payment_proposals payment_proposals_destination_account_id_fkey`
- fk constraint: `payment_proposals payment_proposals_payment_id_fkey`
- fk constraint: `payment_proposals payment_proposals_payment_method_id_fkey`
- fk constraint: `payment_proposals payment_proposals_workspace_id_fkey`
- function: `accept_payment_proposal(uuid, uuid, uuid, text)`
- function: `assert_month_open_at(uuid, timestamp with time zone)`
- function: `cancel_payment_proposal(uuid, text)`
- function: `confirmation_statement()`
- function: `create_invitation(uuid, text, text, integer, uuid)`
- function: `current_operational_mode()`
- function: `inspect_invitation(text)`
- function: `list_invitations(uuid)`
- function: `proposal_identity(jsonb, bigint, timestamp with time zone)`
- function: `propose_payment(uuid, bigint, timestamp with time zone, uuid, uuid, text, text, jsonb, text, integer)`
- function: `redeem_invitation(text, uuid, text)`
- function: `reject_payment_proposal(uuid, text)`
- function: `require_member(uuid)`
- function: `workspace_ids()`
- index: `fk_b709d9b04a3c`
- index: `fk_dffd8c232c63`
- index: `invitations_pending`
- index: `payment_proposals_one_open_per_identity`
- index: `payment_proposals_open_idx`
- index: `reactions_subject`
- index: `weekly_report_blocks_report`
- index: `weekly_report_version_blocks_version`
- policy: `invitations owner_all`
- policy: `payment_proposals client_read_own`
- policy: `payment_proposals owner_all`
- table: `invitations`
- table: `payment_proposals`
- trigger: `invitations invitations_operational_mode`
- trigger: `payment_proposals payment_proposals_operational_mode`
- view: `client_payment_proposals`
