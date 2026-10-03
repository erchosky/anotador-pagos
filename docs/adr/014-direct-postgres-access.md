# ADR-014 — Server talks to PostgreSQL directly, as the requesting user

**Status:** accepted · 2026-08-26 (supersedes the PostgREST assumption in ADR-011)

## Context

The security model lives in SQL: RLS policies, `client_*` projection views and
single-transaction RPC functions. Two problems appeared when wiring the app:

1. `supabase-js` can only speak PostgREST. It cannot run the joins and window
   queries the dashboards need without materialising a view for every screen,
   and it cannot span a transaction — the very reason ADR-011 exists.
2. This machine has no Docker, so `supabase start` is unavailable and the app
   could not be run or visually verified at all before cloud credentials exist
   (INFRASTRUCTURE §2).

## Decision

Server-side data access uses **node-postgres**, connecting to the same
PostgreSQL that Supabase hosts, and impersonating the requesting user exactly
the way PostgREST does:

```sql
begin;
set local role authenticated;
set local request.jwt.claims = '{"sub":"<user id>","role":"authenticated"}';
-- queries run here, under the user's RLS policies
commit;
```

The user id comes from the Supabase session, verified server-side by
`@supabase/ssr` before any query runs. Supabase Auth still owns identity,
passwords, sessions and 2FA; Supabase Storage still owns files. Only the data
path changes.

Consequences of this shape:

- RLS is enforced by the database for every read and write, and the integration
  and RLS suites exercise the *same* code path the app uses.
- Multi-statement operations are real transactions.
- Local development and CI run against plain PostgreSQL 16 with no Docker; the
  only difference in production is the connection string and the auth provider.

## Auth providers

`shared/auth` has two implementations behind one interface:

| Provider | When | Identity source |
|---|---|---|
| `supabase` | always in production | Supabase Auth (cookies via `@supabase/ssr`) |
| `local` | development only, `AUTH_PROVIDER=local` | `auth.users` + `crypt()`, signed HMAC cookie |

The local provider **throws at import time when `NODE_ENV === 'production'`**.
It exists only to replace the Supabase Auth container that Docker would have
provided, so the UI can be built, run and visually verified before cloud
credentials exist.

## Consequences

- Connection pooling matters on serverless: production uses Supabase's
  transaction pooler (Supavisor), with a small `max` per instance. At two users
  this is far from any limit.
- PostgREST is not used, so no table needs to be exposed through it; that is a
  security gain, not a loss.
- Realtime is not used (the app has no live-collaboration requirement).
- Swapping the database provider later means changing a connection string, not
  rewriting queries — less lock-in, not more (§225).
