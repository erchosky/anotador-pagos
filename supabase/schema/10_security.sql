-- 10_security
-- Security: row-level security on every table, every policy, and every
-- grant — decided here, on purpose, never inherited.
--
--   anon          nothing
--   authenticated SELECT on the tables the screens read; INSERT/UPDATE/DELETE
--                 only where the application writes rows directly (profiles,
--                 accounts, categories, attachment versions, weekly reports,
--                 notifications, comments, reactions, push subscriptions);
--                 money, evidence and configuration move only through the
--                 SECURITY DEFINER functions; EXECUTE on the API functions
--   service_role  everything (backup, restore, cron, maintenance)
--
-- Policies use `workspace_id = any (app.owner_workspaces())`: the membership
-- set is computed once per statement and the planner can use an index,
-- instead of one `app.is_owner(workspace_id)` call per row.

set check_function_bodies = off;

alter table public.accounts enable row level security;

alter table public.agreement_pauses enable row level security;

alter table public.agreement_rates enable row level security;

alter table public.agreements enable row level security;

alter table public.app_settings enable row level security;

alter table public.attachment_links enable row level security;

alter table public.attachment_versions enable row level security;

alter table public.attachments enable row level security;

alter table public.audit_events enable row level security;

create policy audit_read on public.audit_events for select to authenticated using (workspace_id = any (app.owner_workspaces()));

alter table public.billing_periods enable row level security;

alter table public.comments enable row level security;

alter table public.day_cancellation_lines enable row level security;

create policy day_cancellation_lines_read on public.day_cancellation_lines for select to authenticated
  using ((workspace_id = any (app.owner_workspaces()) or exists (
    select 1 from public.day_cancellations c
    where c.id = cancellation_id and c.client_user_id = ( select auth.uid() as uid) and c.workspace_id = any (app.member_workspaces()))));

alter table public.day_cancellations enable row level security;

create policy day_cancellations_read on public.day_cancellations for select to authenticated
  using ((workspace_id = any (app.owner_workspaces()) or (client_user_id = ( select auth.uid() as uid) and workspace_id = any (app.member_workspaces()))));

create policy comments_insert_own on public.comments for insert to authenticated with check (((author_id = ( select auth.uid() as uid)) and workspace_id = any (app.member_workspaces()) and app.can_read_version(subject_id)));

create policy comments_read on public.comments for select to authenticated using (((deleted_at is null) and workspace_id = any (app.member_workspaces()) and app.can_read_version(subject_id)));

create policy comments_update_own on public.comments for update to authenticated using (((author_id = ( select auth.uid() as uid)) or workspace_id = any (app.owner_workspaces()))) with check (((author_id = ( select auth.uid() as uid)) or workspace_id = any (app.owner_workspaces())));

create policy confirmation_lines_owner_delete on public.payment_confirmation_request_lines for delete to authenticated using (workspace_id = any (app.owner_workspaces()));

create policy confirmation_lines_owner_insert on public.payment_confirmation_request_lines for insert to authenticated with check (workspace_id = any (app.owner_workspaces()));

create policy confirmation_lines_owner_update on public.payment_confirmation_request_lines for update to authenticated using (workspace_id = any (app.owner_workspaces())) with check (workspace_id = any (app.owner_workspaces()));

create policy confirmation_lines_read on public.payment_confirmation_request_lines for select to authenticated using ((workspace_id = any (app.owner_workspaces()) or app.can_read_confirmation_request(request_id)));

create policy confirmation_requests_owner_delete on public.payment_confirmation_requests for delete to authenticated using (workspace_id = any (app.owner_workspaces()));

create policy confirmation_requests_owner_insert on public.payment_confirmation_requests for insert to authenticated with check (workspace_id = any (app.owner_workspaces()));

create policy confirmation_requests_owner_update on public.payment_confirmation_requests for update to authenticated using (workspace_id = any (app.owner_workspaces())) with check (workspace_id = any (app.owner_workspaces()));

create policy confirmation_requests_read on public.payment_confirmation_requests for select to authenticated using ((workspace_id = any (app.owner_workspaces()) or (client_user_id = ( select auth.uid() as uid))));

-- El enlace lo ve quien lo puede administrar. Las filas se escriben sólo
-- desde las funciones security definer, nunca a mano desde una sesión.
create policy receipt_links_owner_read on public.payment_receipt_links for select to authenticated using (workspace_id = any (app.owner_workspaces()));

create policy confirmations_read on public.payment_confirmations for select to authenticated using ((workspace_id = any (app.owner_workspaces()) or (client_user_id = ( select auth.uid() as uid))));

alter table public.expense_categories enable row level security;

alter table public.exports enable row level security;

alter table public.finance_entries enable row level security;

alter table public.finance_transactions enable row level security;

alter table public.funding_lots enable row level security;

alter table public.idempotency_keys enable row level security;

create policy idempotency_keys_internal_only on public.idempotency_keys to authenticated using (false) with check (false);

alter table public.income_expectations enable row level security;

alter table public.income_sources enable row level security;

alter table public.job_runs enable row level security;

create policy job_runs_owner_read on public.job_runs for select to authenticated using ((cardinality(app.owner_workspaces()) > 0));

alter table public.memberships enable row level security;

create policy memberships_owner_delete on public.memberships for delete to authenticated using (workspace_id = any (app.owner_workspaces()));

create policy memberships_owner_insert on public.memberships for insert to authenticated with check (workspace_id = any (app.owner_workspaces()));

create policy memberships_owner_update on public.memberships for update to authenticated using (workspace_id = any (app.owner_workspaces())) with check (workspace_id = any (app.owner_workspaces()));

create policy memberships_read_own on public.memberships for select to authenticated using (((user_id = ( select auth.uid() as uid)) or workspace_id = any (app.owner_workspaces())));

alter table public.monthly_closure_events enable row level security;

alter table public.monthly_closures enable row level security;

alter table public.notifications enable row level security;

create policy notifications_read_own on public.notifications for select to authenticated using ((user_id = ( select auth.uid() as uid)));

create policy notifications_update_own on public.notifications for update to authenticated using ((user_id = ( select auth.uid() as uid))) with check ((user_id = ( select auth.uid() as uid)));

alter table public.operational_mode enable row level security;

create policy operational_mode_read on public.operational_mode for select to authenticated using (true);

create policy owner_all on public.accounts to authenticated using (workspace_id = any (app.owner_workspaces())) with check (workspace_id = any (app.owner_workspaces()));

create policy owner_all on public.agreement_pauses to authenticated using (workspace_id = any (app.owner_workspaces())) with check (workspace_id = any (app.owner_workspaces()));

create policy owner_all on public.agreement_rates to authenticated using (workspace_id = any (app.owner_workspaces())) with check (workspace_id = any (app.owner_workspaces()));

create policy owner_all on public.agreements to authenticated using (workspace_id = any (app.owner_workspaces())) with check (workspace_id = any (app.owner_workspaces()));

create policy owner_all on public.app_settings to authenticated using (workspace_id = any (app.owner_workspaces())) with check (workspace_id = any (app.owner_workspaces()));

create policy owner_all on public.attachment_links to authenticated using (workspace_id = any (app.owner_workspaces())) with check (workspace_id = any (app.owner_workspaces()));

create policy owner_all on public.attachment_versions to authenticated using (workspace_id = any (app.owner_workspaces())) with check (workspace_id = any (app.owner_workspaces()));

create policy owner_all on public.attachments to authenticated using (workspace_id = any (app.owner_workspaces())) with check (workspace_id = any (app.owner_workspaces()));

create policy owner_all on public.billing_periods to authenticated using (workspace_id = any (app.owner_workspaces())) with check (workspace_id = any (app.owner_workspaces()));

create policy owner_all on public.expense_categories to authenticated using (workspace_id = any (app.owner_workspaces())) with check (workspace_id = any (app.owner_workspaces()));

create policy owner_all on public.exports to authenticated using (workspace_id = any (app.owner_workspaces())) with check (workspace_id = any (app.owner_workspaces()));

create policy owner_all on public.finance_entries to authenticated using (workspace_id = any (app.owner_workspaces())) with check (workspace_id = any (app.owner_workspaces()));

create policy owner_all on public.finance_transactions to authenticated using (workspace_id = any (app.owner_workspaces())) with check (workspace_id = any (app.owner_workspaces()));

create policy owner_all on public.funding_lots to authenticated using (workspace_id = any (app.owner_workspaces())) with check (workspace_id = any (app.owner_workspaces()));

create policy owner_all on public.income_expectations to authenticated using (workspace_id = any (app.owner_workspaces())) with check (workspace_id = any (app.owner_workspaces()));

create policy owner_all on public.income_sources to authenticated using (workspace_id = any (app.owner_workspaces())) with check (workspace_id = any (app.owner_workspaces()));

create policy owner_all on public.monthly_closure_events to authenticated using (workspace_id = any (app.owner_workspaces())) with check (workspace_id = any (app.owner_workspaces()));

create policy owner_all on public.monthly_closures to authenticated using (workspace_id = any (app.owner_workspaces())) with check (workspace_id = any (app.owner_workspaces()));

create policy owner_all on public.payment_allocations to authenticated using (workspace_id = any (app.owner_workspaces())) with check (workspace_id = any (app.owner_workspaces()));

create policy owner_all on public.payment_methods to authenticated using (workspace_id = any (app.owner_workspaces())) with check (workspace_id = any (app.owner_workspaces()));

create policy owner_all on public.payments to authenticated using (workspace_id = any (app.owner_workspaces())) with check (workspace_id = any (app.owner_workspaces()));

create policy owner_all on public.recurring_income_rules to authenticated using (workspace_id = any (app.owner_workspaces())) with check (workspace_id = any (app.owner_workspaces()));

create policy owner_all on public.source_allocations to authenticated using (workspace_id = any (app.owner_workspaces())) with check (workspace_id = any (app.owner_workspaces()));

create policy owner_all on public.weekly_report_blocks to authenticated using (workspace_id = any (app.owner_workspaces())) with check (workspace_id = any (app.owner_workspaces()));

create policy owner_all on public.weekly_report_version_blocks to authenticated using (workspace_id = any (app.owner_workspaces())) with check (workspace_id = any (app.owner_workspaces()));

create policy owner_all on public.weekly_report_versions to authenticated using (workspace_id = any (app.owner_workspaces())) with check (workspace_id = any (app.owner_workspaces()));

create policy owner_all on public.weekly_reports to authenticated using (workspace_id = any (app.owner_workspaces())) with check (workspace_id = any (app.owner_workspaces()));

alter table public.payment_allocations enable row level security;

alter table public.payment_confirmation_request_lines enable row level security;

alter table public.payment_confirmation_requests enable row level security;

alter table public.payment_confirmations enable row level security;

alter table public.payment_receipt_links enable row level security;

alter table public.payment_methods enable row level security;

alter table public.payment_notices enable row level security;

create policy payment_notices_read on public.payment_notices for select to authenticated
  using ((workspace_id = any (app.owner_workspaces()) or (client_user_id = ( select auth.uid() as uid) and workspace_id = any (app.member_workspaces()))));

alter table public.payments enable row level security;

alter table public.profiles enable row level security;

create policy profiles_read on public.profiles for select to authenticated using (((id = ( select auth.uid() as uid)) or (exists ( select 1
   from (public.memberships mine
     join public.memberships theirs on ((theirs.workspace_id = mine.workspace_id)))
  where ((mine.user_id = ( select auth.uid() as uid)) and (mine.status = 'ACTIVE'::public.member_status) and (theirs.user_id = profiles.id) and (theirs.status = 'ACTIVE'::public.member_status))))));

create policy profiles_update_own on public.profiles for update to authenticated using ((id = ( select auth.uid() as uid))) with check ((id = ( select auth.uid() as uid)));

alter table public.push_subscriptions enable row level security;

create policy push_subscriptions_own on public.push_subscriptions to authenticated using (((user_id = ( select auth.uid() as uid)) and workspace_id = any (app.member_workspaces()))) with check (((user_id = ( select auth.uid() as uid)) and workspace_id = any (app.member_workspaces())));

alter table public.rate_limit_counters enable row level security;

create policy rate_limit_counters_internal_only on public.rate_limit_counters to authenticated using (false) with check (false);

alter table public.reactions enable row level security;

create policy reactions_delete_own on public.reactions for delete to authenticated using ((user_id = ( select auth.uid() as uid)));

create policy reactions_insert_own on public.reactions for insert to authenticated with check (((user_id = ( select auth.uid() as uid)) and workspace_id = any (app.member_workspaces()) and app.can_read_version(subject_id)));

create policy reactions_read on public.reactions for select to authenticated using ((workspace_id = any (app.member_workspaces()) and app.can_read_version(subject_id)));

alter table public.recurring_income_rules enable row level security;

alter table public.source_allocations enable row level security;

alter table public.storage_uploads enable row level security;

create policy storage_uploads_internal_only on public.storage_uploads to authenticated using (false) with check (false);

alter table public.weekly_report_blocks enable row level security;

alter table public.weekly_report_version_blocks enable row level security;

alter table public.weekly_report_versions enable row level security;

alter table public.weekly_reports enable row level security;

alter table public.workspaces enable row level security;

create policy workspaces_read on public.workspaces for select to authenticated using (app.is_member(id));

create policy workspaces_update on public.workspaces for update to authenticated using (app.is_owner(id)) with check (app.is_owner(id));

-- Tables: nothing for anon; select for authenticated where the screens read,
-- writes only where the application writes rows directly; all for service_role.
revoke all on all tables in schema public from public, anon, authenticated;
grant usage on schema public to anon, authenticated, service_role;
grant usage on schema app to authenticated, service_role;
grant all on all tables in schema public to service_role;
grant select, update on public.accounts to authenticated;
grant select on public.agreement_pauses to authenticated;
grant select on public.agreement_rates to authenticated;
grant select on public.agreements to authenticated;
grant select on public.app_settings to authenticated;
grant select on public.attachment_links to authenticated;
grant select, update on public.attachment_versions to authenticated;
grant select on public.attachments to authenticated;
grant select on public.audit_events to authenticated;
grant select on public.billing_periods to authenticated;
grant select, insert, update (body, edited_at, deleted_at, deleted_by) on public.comments to authenticated;
grant select on public.day_cancellation_lines to authenticated;
grant select on public.day_cancellations to authenticated;
grant select, insert, update on public.expense_categories to authenticated;
grant select on public.exports to authenticated;
grant select on public.finance_entries to authenticated;
grant select on public.finance_transactions to authenticated;
grant select on public.funding_lots to authenticated;
grant select on public.income_expectations to authenticated;
grant select on public.income_sources to authenticated;
grant select on public.job_runs to authenticated;
grant select on public.memberships to authenticated;
grant select on public.monthly_closure_events to authenticated;
grant select on public.monthly_closures to authenticated;
grant select, update (read_at) on public.notifications to authenticated;
grant select on public.operational_mode to authenticated;
grant select on public.payment_allocations to authenticated;
grant select on public.payment_confirmation_request_lines to authenticated;
grant select on public.payment_confirmation_requests to authenticated;
grant select on public.payment_confirmations to authenticated;
grant select on public.payment_receipt_links to authenticated;
grant select on public.payment_methods to authenticated;
grant select on public.payment_notices to authenticated;
grant select on public.payments to authenticated;
grant select, update (display_name, username, avatar_url, locale, timezone) on public.profiles to authenticated;
grant select, insert, update, delete on public.push_subscriptions to authenticated;
grant select, insert, delete on public.reactions to authenticated;
grant select on public.recurring_income_rules to authenticated;
grant select on public.source_allocations to authenticated;
grant select on public.weekly_report_blocks to authenticated;
grant select on public.weekly_report_version_blocks to authenticated;
grant select on public.weekly_report_versions to authenticated;
grant select, update on public.weekly_reports to authenticated;
grant select on public.workspaces to authenticated;

-- Views: read-only for authenticated (the client views filter by membership inside).
grant select on public.account_balances to authenticated;
grant select on public.billing_period_balances to authenticated;
grant select on public.client_agreements to authenticated;
grant select on public.client_billing_periods to authenticated;
grant select on public.client_monthly_summary to authenticated;
grant select on public.client_payment_attachments to authenticated;
grant select on public.client_payment_confirmations to authenticated;
grant select on public.client_payment_history to authenticated;
grant select on public.client_payment_refunds to authenticated;
grant select on public.client_payment_weeks to authenticated;
grant select on public.client_payments to authenticated;
grant select on public.client_publication_blocks to authenticated;
grant select on public.client_shared_attachments to authenticated;
grant select on public.client_weekly_publications to authenticated;
grant select on public.confirmed_billing_periods to authenticated;
grant select on public.expense_funding_breakdown to authenticated;
grant select on public.funding_lot_balances to authenticated;
grant select on public.monthly_obligations to authenticated;
grant select on public.payment_balances to authenticated;
grant select on public.payment_extras to authenticated;
grant select on public.source_available_funds to authenticated;

-- Functions: the api surface for authenticated; internal helpers, jobs and the
-- bootstrap for service_role only. public and anon never execute anything.
-- Only the project's own functions: the citext/pgcrypto/unaccent/btree_gist
-- functions that live in public keep their default EXECUTE for everyone.
do $$
declare r record;
begin
  for r in
    select p.oid::regprocedure as fn
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname in ('public', 'app')
      and not exists (select 1 from pg_depend d where d.objid = p.oid and d.classid = 'pg_proc'::regclass and d.deptype = 'e')
  loop
    execute format('revoke all on function %s from public, anon, authenticated', r.fn);
    execute format('grant execute on function %s to service_role', r.fn);
  end loop;
end $$;
grant execute on function app.billing_status(p_due bigint, p_allocated bigint, p_voided_at timestamp with time zone) to authenticated;
grant execute on function app.can_read_agreement(p_agreement uuid) to authenticated;
grant execute on function app.can_read_confirmation_request(p_request uuid) to authenticated;
grant execute on function app.can_read_version(p_version uuid) to authenticated;
grant execute on function app.confirmation_matches_allocations(p_request uuid) to authenticated;
grant execute on function app.confirmation_payment_changed(p_request uuid) to authenticated;
grant execute on function app.confirmation_statement_v2(p_method_code text, p_method_name text, p_amount_minor bigint, p_paid_at timestamp with time zone, p_owner_name text, p_weeks text) to authenticated;
grant execute on function app.confirmation_statement_v3(p_method_code text, p_method_name text, p_amount_minor bigint, p_paid_at timestamp with time zone, p_owner_name text, p_weeks text) to authenticated;
grant execute on function app.day_cancellation_status(p_withdrawn_at timestamp with time zone, p_confirmed_at timestamp with time zone, p_annulled_at timestamp with time zone, p_expires_at timestamp with time zone) to authenticated;
grant execute on function app.confirmation_status(p_revoked_at timestamp with time zone, p_confirmed_at timestamp with time zone, p_expires_at timestamp with time zone) to authenticated;
grant execute on function app.current_workspace() to authenticated;
grant execute on function app.default_account_type_for(p_code text) to authenticated;
grant execute on function app.describe_weeks(p_request_lines jsonb) to authenticated;
grant execute on function app.extra_clause(p_extra_minor bigint, p_total_minor bigint) to authenticated;
grant execute on function app.extra_source(p_workspace uuid) to authenticated;
grant execute on function app.installment_amount(p_monthly_minor bigint, p_index integer) to authenticated;
grant execute on function app.installment_bounds(p_month date, p_index integer) to authenticated;
grant execute on function app.installment_index(p_date date) to authenticated;
grant execute on function app.installment_of(p_date date) to authenticated;
grant execute on function app.month_installments(p_month date, p_monthly_minor bigint) to authenticated;
grant execute on function app.entry_funded(p_entry uuid) to authenticated;
grant execute on function app.is_client(p_workspace uuid) to authenticated;
grant execute on function app.is_member(p_workspace uuid) to authenticated;
grant execute on function app.is_owner(p_workspace uuid) to authenticated;
grant execute on function app.lot_consumed(p_lot uuid) to authenticated;
grant execute on function app.month_label(p_month date) to authenticated;
grant execute on function app.payment_allocated(p_payment uuid) to authenticated;
grant execute on function app.payment_available(p_payment uuid) to authenticated;
grant execute on function app.payment_extra_refunded(p_payment uuid) to authenticated;
grant execute on function app.payment_refunded(p_payment uuid) to authenticated;
grant execute on function app.period_allocated(p_period uuid) to authenticated;
grant execute on function app.period_visible_to_client(p_period uuid) to authenticated;
grant execute on function app.rate_on(p_agreement uuid, p_date date) to authenticated;
grant execute on function app.require_owner(p_workspace uuid) to authenticated;
grant execute on function app.week_is_paused(p_agreement uuid, p_starts_on date, p_ends_on date) to authenticated;
grant execute on function public.agreement_health(p_workspace uuid) to authenticated;
grant execute on function public.archived_attachments(p_workspace uuid) to authenticated;
grant execute on function public.close_month(p_workspace uuid, p_month date, p_idempotency_key text) to authenticated;
grant execute on function public.confirm_payment_for_payment(p_payment uuid, p_signature_upload uuid, p_extra_minor bigint) to authenticated;
grant execute on function public.confirm_payment_request(p_token text, p_signature_upload uuid, p_extra_minor bigint) to authenticated;
grant execute on function public.confirmation_request_by_token(p_token text) to authenticated;
grant execute on function public.create_payment_receipt_link(p_payment uuid, p_token text, p_expires_in_days integer) to authenticated;
grant execute on function public.revoke_payment_receipt_link(p_payment uuid) to authenticated;
grant execute on function public.payment_receipt(p_payment uuid) to authenticated;
grant execute on function public.confirmation_request_for_payment(p_payment uuid) to authenticated;
grant execute on function public.coverage_summary(p_agreement uuid) to authenticated;
grant execute on function public.agreement_settlement(p_agreement uuid, p_ends_on date) to authenticated;
grant execute on function public.client_payment_methods() to authenticated;
grant execute on function public.dismiss_payment_notice(p_notice uuid, p_reason text) to authenticated;
grant execute on function public.end_agreement(p_agreement uuid, p_ends_on date, p_reason text) to authenticated;
grant execute on function public.reopen_agreement(p_agreement uuid) to authenticated;
grant execute on function public.resolve_payment_notice(p_notice uuid, p_payment uuid) to authenticated;
grant execute on function public.submit_payment_notice(p_amount_minor bigint, p_paid_on date, p_payment_method_id uuid, p_note text, p_proof_upload uuid) to authenticated;
grant execute on function public.annul_day_cancellation(p_cancellation uuid, p_reason text) to authenticated;
grant execute on function public.confirm_day_cancellation(p_cancellation uuid, p_signature_upload uuid) to authenticated;
grant execute on function public.day_cancellation_preview(p_agreement uuid, p_starts_on date, p_ends_on date) to authenticated;
grant execute on function public.request_day_cancellation(p_agreement uuid, p_starts_on date, p_ends_on date, p_reason text, p_lines jsonb, p_expires_in_days integer) to authenticated;
grant execute on function public.withdraw_day_cancellation(p_cancellation uuid, p_reason text) to authenticated;
grant execute on function public.create_account(p_workspace uuid, p_name text, p_type account_type, p_opening_balance_minor bigint, p_opening_date date, p_icon text, p_notes text) to authenticated;
grant execute on function public.delete_attachment(p_attachment uuid) to authenticated;
grant execute on function public.delete_comment(p_comment uuid) to authenticated;
grant execute on function public.ensure_billing_periods(p_workspace uuid, p_today date) to authenticated;
grant execute on function public.ensure_weekly_report(p_billing_period uuid) to authenticated;
grant execute on function public.entity_attachments(p_entity_type attachment_entity, p_entity_id uuid) to authenticated;
grant execute on function public.expenses_by_category(p_workspace uuid, p_from date, p_to date) to authenticated;
grant execute on function public.extras_summary(p_workspace uuid, p_today date) to authenticated;
grant execute on function public.import_historical_payment(p_agreement uuid, p_amount_minor bigint, p_paid_at timestamp with time zone, p_payment_method_id uuid, p_destination_account_id uuid, p_reference text, p_notes text, p_date_precision text, p_month_total boolean) to authenticated;
grant execute on function public.income_by_source(p_workspace uuid, p_from date, p_to date) to authenticated;
grant execute on function public.link_attachment(p_attachment uuid, p_entity_type attachment_entity, p_entity_id uuid, p_share boolean) to authenticated;
grant execute on function public.mark_viewed(p_kind text, p_id uuid) to authenticated;
grant execute on function public.month_close_checklist(p_workspace uuid, p_month date) to authenticated;
grant execute on function public.month_summary(p_workspace uuid, p_month date) to authenticated;
grant execute on function public.monthly_series(p_workspace uuid, p_from date, p_to date) to authenticated;
grant execute on function public.pause_agreement(p_agreement uuid, p_starts_on date, p_ends_on date, p_reason text) to authenticated;
grant execute on function public.payment_confirmation_state(p_payment uuid) to authenticated;
grant execute on function public.pending_confirmations_for_client() to authenticated;
grant execute on function public.plan_payment_allocation(p_agreement uuid, p_amount_minor bigint) to authenticated;
grant execute on function public.publish_weekly_report(p_report uuid, p_expected_version integer, p_idempotency_key text) to authenticated;
grant execute on function public.readable_attachments(p_ids uuid[]) to authenticated;
grant execute on function public.reallocate_payment(p_payment uuid, p_allocations jsonb, p_reason text) to authenticated;
grant execute on function public.reconcile_account(p_account_id uuid, p_real_balance_minor bigint, p_occurred_on date, p_reason text, p_idempotency_key text) to authenticated;
grant execute on function public.record_expense(p_workspace uuid, p_account_id uuid, p_category_id uuid, p_amount_minor bigint, p_occurred_on date, p_description text, p_notes text, p_funding jsonb, p_idempotency_key text) to authenticated;
grant execute on function public.record_income(p_workspace uuid, p_account_id uuid, p_source_id uuid, p_gross_amount_minor bigint, p_fee_amount_minor bigint, p_occurred_on date, p_description text, p_notes text, p_expectation_id uuid, p_idempotency_key text) to authenticated;
grant execute on function public.record_payment(p_agreement uuid, p_amount_minor bigint, p_paid_at timestamp with time zone, p_payment_method_id uuid, p_destination_account_id uuid, p_reference text, p_notes text, p_allocations jsonb, p_idempotency_key text) to authenticated;
grant execute on function public.record_refund(p_payment uuid, p_amount_minor bigint, p_refunded_at timestamp with time zone, p_reason text, p_idempotency_key text, p_extra_minor bigint) to authenticated;
grant execute on function public.record_transfer(p_workspace uuid, p_from_account_id uuid, p_to_account_id uuid, p_amount_minor bigint, p_occurred_on date, p_description text, p_notes text, p_idempotency_key text) to authenticated;
grant execute on function public.register_attachment(p_workspace uuid, p_kind attachment_kind, p_upload uuid, p_original_filename text, p_thumbnail_upload uuid) to authenticated;
grant execute on function public.register_push_subscription(p_endpoint text, p_p256dh text, p_auth text, p_user_agent text) to authenticated;
grant execute on function public.remove_push_subscription(p_endpoint text) to authenticated;
grant execute on function public.reopen_month(p_workspace uuid, p_month date, p_reason text) to authenticated;
grant execute on function public.request_new_confirmation_link(p_token text) to authenticated;
grant execute on function public.request_payment_confirmation(p_payment uuid, p_period_ids uuid[], p_token text, p_expires_in_days integer) to authenticated;
grant execute on function public.restore_attachment(p_attachment uuid) to authenticated;
grant execute on function public.resume_agreement(p_pause uuid) to authenticated;
grant execute on function public.revoke_payment_confirmation(p_request uuid, p_reason text) to authenticated;
grant execute on function public.save_weekly_report_draft(p_report uuid, p_expected_version integer, p_title text, p_blocks jsonb) to authenticated;
grant execute on function public.set_agreement_rate(p_agreement uuid, p_amount_minor bigint, p_effective_from date, p_today date) to authenticated;
grant execute on function public.set_attachment_shared(p_attachment uuid, p_entity_type attachment_entity, p_entity_id uuid, p_shared boolean) to authenticated;
grant execute on function public.set_historical_payment_precision(p_payment uuid, p_date_precision text, p_month_total boolean) to authenticated;
grant execute on function public.set_operational_mode(p_mode text, p_reason text) to authenticated;
grant execute on function public.settle_history(p_agreement uuid, p_through date) to authenticated;
grant execute on function public.unlink_attachment(p_attachment uuid, p_entity_type attachment_entity, p_entity_id uuid) to authenticated;
grant execute on function public.void_billing_period(p_period uuid, p_reason text) to authenticated;
grant execute on function public.void_finance_transaction(p_transaction uuid, p_reason text) to authenticated;
grant execute on function public.void_payment(p_payment uuid, p_reason text, p_idempotency_key text) to authenticated;
grant execute on function public.withdraw_publication(p_version uuid, p_reason text) to authenticated;
grant execute on function public.workspace_members(p_workspace uuid) to authenticated;
grant execute on function app.owner_workspaces() to authenticated;
grant execute on function app.member_workspaces() to authenticated;
