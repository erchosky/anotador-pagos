-- ---------------------------------------------------------------------------
-- Local-only bootstrap.
--
-- Supabase provides these roles, the `auth` schema and its helper functions.
-- This machine has no Docker, so local development and CI run against a plain
-- PostgreSQL 16 with a faithful-enough shim (INFRASTRUCTURE.md §2).
-- NEVER applied to a Supabase project.
-- ---------------------------------------------------------------------------

-- Supabase ships pgcrypto; locally we need it for `crypt()` in the development
-- auth provider (ADR-014).
create extension if not exists pgcrypto;

do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then
    create role anon nologin noinherit;
  end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then
    create role authenticated nologin noinherit;
  end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then
    create role service_role nologin noinherit bypassrls;
  end if;
end
$$;

grant anon, authenticated, service_role to current_user;

create schema if not exists auth;

create table if not exists auth.users (
  id uuid primary key default gen_random_uuid(),
  email text unique,
  encrypted_password text,
  raw_user_meta_data jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

-- Mirrors Supabase's helpers: they read the request's JWT claims, which the
-- tests set with `set local request.jwt.claims = '{"sub": "..."}'`.
create or replace function auth.jwt()
returns jsonb
language sql
stable
as $$
  select coalesce(
    nullif(current_setting('request.jwt.claims', true), '')::jsonb,
    '{}'::jsonb
  );
$$;

create or replace function auth.uid()
returns uuid
language sql
stable
as $$
  select nullif(auth.jwt() ->> 'sub', '')::uuid;
$$;

create or replace function auth.role()
returns text
language sql
stable
as $$
  select coalesce(auth.jwt() ->> 'role', current_setting('role', true));
$$;

grant usage on schema auth to anon, authenticated, service_role;
grant select on auth.users to authenticated, service_role;
