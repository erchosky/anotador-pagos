-- 11_operations
-- Operations: the pg_cron schedule (when the extension exists), the
-- preflight helpers and the canonical schema version.

set check_function_bodies = off;

-- The canonical schema version. The application, the preflight and the
-- health page compare against this instead of counting migration files: a
-- database built from `supabase/schema` and one that reached the same state
-- through forward migrations answer the same.
create function app.schema_version() returns text
    language sql immutable
    set search_path to ''
    as $$
  select 'v1.11-2026-09-27';
$$;

-- What the preflight checks: every table has RLS and at least one policy
-- (the three infrastructure tables are read and written by the service role only).
create function app.tables_without_rls() returns table(table_name text)
    language sql stable
    set search_path to ''
    as $$
  select c.relname::text
  from pg_class c
  join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public' and c.relkind = 'r' and not c.relrowsecurity;
$$;

create function app.tables_without_policies() returns table(table_name text)
    language sql stable
    set search_path to ''
    as $$
  select t.tablename::text
  from pg_tables t
  where t.schemaname = 'public'
    and t.tablename not in ('idempotency_keys', 'rate_limit_counters', 'schema_migrations')
    and not exists (
      select 1 from pg_policies p
      where p.schemaname = 'public' and p.tablename = t.tablename
    );
$$;

revoke all on function app.schema_version(), app.tables_without_rls(), app.tables_without_policies() from public, anon;
grant execute on function app.schema_version(), app.tables_without_rls(), app.tables_without_policies() to authenticated, service_role;

-- Scheduling (AUTOMATIONS.md). The automations are idempotent functions; the
-- scheduler only calls them. `pg_cron` exists on Supabase but not on a plain
-- PostgreSQL, so the block is a no-op where it is absent. Times are UTC:
-- 23:05 UTC is early morning in Europe/Madrid, so a month's installments
-- exist before the OWNER opens the app on its first day. Jobs that need the
-- Storage API run from the Vercel Cron route instead.
do $$
begin
  if not exists (select 1 from pg_available_extensions where name = 'pg_cron') then
    raise notice 'pg_cron is not available here; schedule the jobs on the platform that has it';
    return;
  end if;

  create extension if not exists pg_cron;

  perform cron.unschedule(jobname)
  from cron.job
  where jobname in ('ensure_billing_periods', 'create_income_expectations', 'run_notification_jobs', 'purge_notifications');

  perform cron.schedule('ensure_billing_periods', '5 23 * * *', $job$ select public.ensure_billing_periods(id) from public.workspaces $job$);
  perform cron.schedule('run_notification_jobs', '0 7 * * *', $job$ select public.run_notification_jobs() $job$);
  perform cron.schedule('purge_notifications', '30 3 * * 0', $job$ select public.purge_notifications() $job$);
end
$$;

