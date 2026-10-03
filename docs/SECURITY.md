# SECURITY

> **V1 scope (2026-09-16)**
> - Two fixed accounts: OWNER + CLIENT
> - Invitations: OUT OF V1 / dormant
> - Payment proposals: OUT OF V1 / dormant
> - Payments are recorded by OWNER after external receipt
> - Payment confirmations are optional evidence after payment registration


## 1. Threat model (who we defend against)

| Threat | Mitigation |
|---|---|
| CLIENT reads OWNER private finance | RLS default-deny + `client_*` projections + server guards + negative tests |
| CLIENT tampers with amounts via API | all writes go through RPCs with permission checks; CLIENT has no INSERT/UPDATE policy on money tables |
| Account enumeration | no public registration, no username→email endpoint, generic auth errors, rate limiting |
| Invitation token brute force | invitations are OUT OF V1 / dormant: no route accepts a token. The dormant functions keep the 256-bit token, `sha256`-only storage, single use and expiry |
| Confirmation link forwarded or leaked | the token only locates the request; confirming requires being logged in as the CLIENT named in it |
| Someone signs on the CLIENT's behalf | no `INSERT` policy on confirmation tables; the RPC compares `auth.uid()` against `client_user_id` and refuses the OWNER too |
| Snapshot altered after the CLIENT saw it | amounts, method, `paid_at` and `expires_at` are frozen by trigger; the request must be revoked and reissued |
| Stolen signed URL | short TTL (60 s–5 min), per-request issuance, path is unguessable UUIDs, revocable by re-issuing |
| Leaked service role key | service role used **only** in server-only modules never imported by client code; CI grep gate; never in `NEXT_PUBLIC_*` |
| Session theft | httpOnly secure cookies via `@supabase/ssr`; a removed membership ends access on the next request (§2). **No** MFA and **no** session list exist — see §2 |
| A caller describes a file or a signature that is not there | upload tickets (§4): the server that validated and stored the bytes writes the ticket; the financial RPC consumes it in its own transaction; the old path/mime/size/hash arguments no longer exist |
| A file shared on one payment leaking through another | sharing lives on `attachment_links.shared_with_client`, per relation, not per file |
| A report naming another workspace's file | `app.assert_report_attachment` on save, on publish and as a row trigger |
| Writes during a backup or an incident | `operational_mode` READ_ONLY / MAINTENANCE, refused by statement triggers on every money, evidence and content table; only the OWNER's switch, read receipts and service-role jobs pass |
| XSS through report content | blocks are structured JSON, rendered as React elements; no `dangerouslySetInnerHTML`; strict CSP |
| Clickjacking | `frame-ancestors 'none'` |
| Data leak through logs | structured logging with an allowlist of fields; money amounts and ids only, never tokens or payloads |
| Accidental destruction | no hard deletes on money; void/refund/archive; DB backups + backup export |
| Preview env hitting prod DB | separate Supabase projects per environment; env validation at boot |

## 2. Authentication

- Supabase Auth holds the identity (email + password); people sign in with a
  **username + password**. `/entrar` resolves the username to the email on the
  server with the service role and calls Auth with it. The email never reaches
  the browser, the form learns only "usuario o contraseña incorrectos", and a
  username nobody has still goes through Auth with a placeholder address so a
  wrong user and a wrong password cost the same time. Public sign-up is
  disabled in project settings *and* by the absence of any sign-up route.
- `profiles.username` is unique (`citext`, `^[a-z0-9_.-]{3,32}$`), chosen with
  `account:create --username`, and editable by its
  owner from their profile. Rate limiting keys on the username.
- OWNER bootstrap is a one-shot CLI/seed script requiring the service role key,
  run by the operator; it refuses to run when an ACTIVE OWNER already exists.
  There is no permanently open bootstrap endpoint (§135).
- **Two fixed accounts: OWNER + CLIENT, both created from the server** with
  `pnpm account:create`. Invitations are **OUT OF V1 / dormant**: there is no
  `/invitacion/[token]` route (404, asserted by E2E), no action calls
  `create_invitation` or `redeem_invitation`, and `Ajustes → Personas` only
  lists the two accounts. The dormant SQL keeps its guards (`require_owner`,
  hardcoded `CLIENT` role, `memberships_single_owner`, no password on an
  existing account) and its integration tests, so the migrations stay
  coherent.
- **Revocation.** There is no session store to revoke against: every request
  resolves the session by looking up an ACTIVE membership
  (`src/shared/auth/session.ts`, one statement), and every RLS helper does
  the same in SQL. Set a membership to `REVOKED` and the person's next
  request — page, action or direct RPC through PostgREST — finds nothing,
  whatever JWT they still hold (`hardening-0048.test.ts`, "a removed
  membership ends access"). Signed storage URLs already issued stay valid for
  their TTL (≤ 5 minutes).
- Password change requires the current password.
- **Not implemented, deliberately**: TOTP MFA for the OWNER, a list of active
  sessions and "cerrar sesión en todos los dispositivos". The development
  auth provider (ADR-014) has no MFA, so none of it could be tested here end
  to end, and a security control that only exists in the interface is worse
  than none. Supabase's leaked-password protection is an Auth setting
  (Authentication → Providers → Email), not code; enable it there.

## 3. Rate limiting (§136, §197)

| Action | Limit (default, configurable) |
|---|---|
| login | 5 / 15 min per username |
| password reset | 3 / hour per email |
| export (PDF/XLSX) | 5 / minute, 60 / day |
| upload | 30 / hour |
| comments | 20 / hour |

Implemented server-side in `rate_limit_counters` (atomic upsert), applied before
any expensive work, returning a friendly Spanish message.

## 4. Storage

Private buckets only. See STORAGE_POLICY.md. Uploads validated for MIME,
extension, magic bytes, size and ownership; paths are
`attachments/{workspace}/{folder}/{uuid}.{ext}` (one representation,
`src/shared/storage/paths.ts`); `sha256` recorded for integrity.

### Upload tickets (0048)

The database never takes a caller's word for a file. The server checks
`file.size` before reading a byte, validates the magic numbers, stores the
object under the workspace's own prefix and writes a row in
`storage_uploads` — user, workspace, purpose (`ATTACHMENT`, `THUMBNAIL`,
`SIGNATURE`, `PAYMENT_PROOF`), path, mime, size, sha256, 30-minute expiry.
`register_attachment`, `confirm_payment_request`,
`confirm_payment_for_payment` (and the dormant `accept_payment_proposal`) take the ticket
id, lock it `FOR UPDATE`, and refuse unless it belongs to `auth.uid()`, to
that workspace, has the right purpose, is unexpired and unused, and — for a
signature — is a PNG of at most 512 KB. Consuming the ticket and writing the
row are one transaction. If that transaction fails the server removes the
object and the ticket; once it commits the object is evidence and is never
removed by application code. Tickets nobody consumed are purged, with their
objects, by the nightly job. The table has no policy for any user role.

### Confirmation tokens

The link the CLIENT receives contains 32 random bytes from `crypto`
(`base64url`). The database stores **only** `sha256(token)` in a `bytea` column
with a unique index; the plain token is returned once, to the OWNER's browser,
and never written anywhere. Losing it means revoking the request and creating
another.

The token is a locator, not an authorisation: `confirm_payment_request` looks
the request up by hash `FOR UPDATE`, then checks that `auth.uid()` is the
`client_user_id` named in it. Possession of the URL alone confirms nothing —
not for a stranger, not for the OWNER. Requests expire (14 days by default) and
can be revoked at any time, and both facts are derived from stored timestamps
rather than a mutable status flag.

## 5. Secrets

- `SUPABASE_SERVICE_ROLE_KEY`, `CRON_SECRET`, SMTP credentials: server-only.
- `.env.example` documents every variable with no real values.
- `shared/env` validates all variables with Zod at boot and fails fast (§289).
- CI gate: no `SERVICE_ROLE` string in any file under a `"use client"` module or
  in `NEXT_PUBLIC_*`.

## 6. HTTP headers (§190)

The `Content-Security-Policy` is built per request in `src/proxy.ts` around
a fresh nonce:

```
script-src 'self' 'nonce-<per request>' 'strict-dynamic'
```

Next stamps that nonce on the scripts it injects, and the single inline script in
the app (the pre-paint theme switch) reads it from the `x-nonce` request header.
There is **no `'unsafe-inline'` in `script-src`**, so injected script does not
run even if it were somehow rendered. `'unsafe-eval'` is added in development
only, for fast refresh.

`style-src` keeps `'unsafe-inline'` on purpose: Next writes inline style
attributes, and injected CSS cannot execute.

The rest is set statically in `next.config.ts`: `X-Content-Type-Options: nosniff`,
`X-Frame-Options: DENY`, `Referrer-Policy: same-origin`,
`Strict-Transport-Security`, a minimal `Permissions-Policy`, and
`X-Robots-Tag: noindex, nofollow` app-wide (§189). `frame-ancestors 'none'`,
`object-src 'none'` and `base-uri 'self'` come from the CSP.

## 7. Error handling (§193)

Users see Spanish, actionable messages ("No hemos podido registrar el pago.").
Technical detail (Postgres codes, stack traces) goes to structured logs with a
correlation id shown to the user for support.

## 8. Dependency hygiene (§285)

`pnpm audit` + outdated review before every release; no abandoned packages; each
non-obvious dependency justified in an ADR or in INFRASTRUCTURE.md.

State on 2026-09-15: `uuid` is overridden to ≥ 11.1.1 in
`pnpm-workspace.yaml` (the advisory concerned `v3/v5/v6` with a caller
buffer; `exceljs` calls only `v4`, verified). `sharp` (through `next`) has
libheif advisories that only matter to the image optimiser, which is off
(`images.unoptimized`; the app never uses `next/image`). `js-yaml` is an
ESLint dependency and never ships. Both are accepted until the next `next`
bump.

State on 2026-09-16 (`pnpm audit`, see PROJECT_STATUS.md for the exact
list): the same advisories, classified as *not exploitable at runtime*
(`sharp`: optimiser off) and *dev only* (`js-yaml`); nothing in the *must
fix* class.

## 8c. Database TLS (2026-09-16)

Every `pg` client — the pool, backup, restore, preflight, bootstrap, seed,
account creation, history import — takes its TLS settings from
`src/shared/database/ssl.ts`. A local database uses none. A remote one is
verified against `DATABASE_SSL_CA` (the Supabase CA, PEM); in production the
connection is refused without it, `DATABASE_SSL_INSECURE` is rejected by the
environment schema, and `sslmode=no-verify` in the URL is stripped so it
cannot win. Outside production `DATABASE_SSL_INSECURE=true` skips
verification, loudly. Before this date each client set
`rejectUnauthorized: false` for any Supabase host: encrypted to whoever
answered. `ssl.test.ts` and `env.test.ts` pin the production rule.

## 8d. Dormant surface (0050)

Invitations and payment proposals are OUT OF V1. Their tables, views,
functions and migrations stay so that backups and older rows remain
restorable, but since `0050_v1_lockdown_and_locks` the roles `authenticated`,
`anon` and PUBLIC hold no privilege on them: `propose_payment`,
`accept_payment_proposal`, `reject_payment_proposal`,
`cancel_payment_proposal`, `create_invitation`, `list_invitations`,
`redeem_invitation`, `inspect_invitation`, `payment_proposals`,
`client_payment_proposals` and `invitations` answer `permission denied` to
OWNER and CLIENT alike, through the pool and through PostgREST. Only
`service_role` keeps them. `tests/rls/v1-lockdown.test.ts` is the negative
matrix; the same calls were run against production on 2026-09-16 with the
OWNER's and the CLIENT's claims, all denied.

Push subscriptions are written only through `register_push_subscription` and
`remove_push_subscription` (`SECURITY DEFINER`, `search_path = ''`): the row
belongs to `auth.uid()`, who must hold an ACTIVE membership, the endpoint must
be `https://`, and an endpoint that changes hands moves to the new user rather
than being refused by RLS.

## 8e. Grants and policies after the SQL rework (0052)

`authenticated` holds SELECT on the tables the screens read and INSERT /
UPDATE / DELETE only where the application writes rows directly (a profile's
own columns, accounts, expense categories, attachment versions, weekly
report drafts, `notifications.read_at`, a comment's own columns, reactions,
push subscriptions). The 27 money, evidence and configuration tables —
payments, allocations, the ledger, weeks, closures, confirmation requests
and confirmations, audit, rates, pauses, agreements, workspaces,
memberships, settings, exports, published versions — are read-only for every
session: they change only through the `SECURITY DEFINER` functions, so no
direct write can skip an invariant. `anon` holds USAGE on `public` and
nothing else; `service_role` holds everything. The preflight's «critical
grants» check and `tests/rls/*` hold the line; `supabase/schema/10_security.sql`
is the one place where all of it is declared. Views are read-only for sessions
too: Supabase's default ACLs grant ALL on every new relation to `anon` and
`authenticated`, so a migration that recreates a view must revoke before it
grants (0055 closed exactly that on seven views; the preflight and
`tests/rls/permissions.test.ts` now refuse a view sessions could write).

Policies read `workspace_id = any (app.owner_workspaces())` (and
`member_workspaces()`): the caller's memberships are fetched once per
statement by a `STABLE SECURITY DEFINER` function, the array is matched per
row and the planner can use the `workspace_id` index. Same rows as the
per-row `app.is_owner(workspace_id)` they replace; measured in
docs/SQL_PERFORMANCE.md.

## 8b. Operational mode

`/salud` lets the OWNER put the installation in `READ_ONLY` or
`MAINTENANCE`. Sign-in, reading, exports and the health page keep working;
every write by a signed-in user is refused — in the friendly layer
(`formAction`) and, independently, by a statement trigger on every table that
holds money, evidence or content, so a direct RPC through PostgREST is refused
too. The service role and pg_cron are exempt. The switch itself is audited.

## 9. Release checklist

- [ ] RLS enabled and forced on every `public` table; policy coverage test green
- [ ] Negative RLS suite green (CLIENT denied on all private tables)
- [ ] Service-role usage audit clean
- [ ] Signed URL TTL verified; no public buckets
- [ ] Rate limits active in production config
- [ ] Security headers verified on deployed URL
- [ ] Supabase: sign-up disabled, email confirmations configured, backups on
- [ ] `.env` parity between Vercel envs; preview never points at production DB
