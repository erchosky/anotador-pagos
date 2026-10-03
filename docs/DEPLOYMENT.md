# DEPLOYMENT

> **V1 scope (2026-09-16)**
> - Two fixed accounts: OWNER + CLIENT
> - Invitations: OUT OF V1 / dormant
> - Payment proposals: OUT OF V1 / dormant
> - Payments are recorded by OWNER after external receipt
> - Payment confirmations are optional evidence after payment registration


> The deployment happened: `anotador-pagos-v3` on Vercel against Supabase
> project `fzijqtlsgtraeloinwzq`. What was actually done, and what remains, is
> in [DEPLOY_RUNBOOK](DEPLOY_RUNBOOK.md); this file is the generic runbook.

The runbook for putting Anotador Pagos in front of the two people who use it.

Everything here has been prepared and, where it can run without cloud
credentials, executed. What could not run is marked **BLOCKED**, and BLOCKED is
never reported as a pass.

```bash
pnpm preflight
```

`preflight` asks the real services rather than reading this file. It prints
PASS, FAIL or SKIP per check; SKIP means a credential is missing.

## Status of the fourteen production steps

| # | Step | State | Evidence |
|---|---|---|---|
| 1 | Supabase project | **BLOCKED** | needs an account; nothing in the code assumes more than a project URL, an anon key and a service role key |
| 2 | Migrations applied in order | **READY** | `pnpm db:bootstrap` applies 29 files by name, records a checksum per file and refuses a file that changed after being applied; verified against PostgreSQL 16 |
| 3 | Supabase Auth | **BLOCKED** | the adapter exists (`shared/auth/supabase-provider.ts`) and is the default outside development; it has never run against a real project |
| 4 | Private Storage | **BLOCKED** | `pnpm preflight --create-buckets` creates `attachments` and `thumbnails` as private and refuses to pass if either is public |
| 5 | RLS | **PASS** | 41 tables, all with RLS and at least one policy, asserted by `preflight` and by 105 RLS tests |
| 6 | Buckets | **BLOCKED** | see 4. `exports` is deliberately not created: exports are generated per request and never stored |
| 7 | Signed URLs | **BLOCKED** | `preflight` uploads an object, proves the public path refuses it, signs it, fetches it and deletes it |
| 8 | OWNER account | **BLOCKED** | `pnpm account:create --role owner …` creates the auth user, the workspace, the catalogues and the agreement |
| 9 | CLIENT account | **BLOCKED** | `pnpm account:create --role client …`; refuses a second active CLIENT |
| 10 | `pg_cron` | **READY** | `0022_cron.sql` schedules four jobs and is a no-op where the extension is absent (as it is locally) |
| 11 | Vercel Cron for Storage cleanup | **PASS** | `/api/cron/storage-cleanup` + `vercel.json`; exercised in development end to end — object removed from the bucket, row marked afterwards |
| 12 | PostgreSQL pool for Vercel | **READY** | `max` defaults to 4 and `preflight` fails a deployment that points at a direct connection or raises the ceiling behind a pooler |
| 13 | Production environment variables | **READY** | `.env.example` lists every one; `shared/env` validates them at boot and refuses the development substitutes in production |
| 14 | Vercel deployment | **BLOCKED** | needs an account; `pnpm build` succeeds locally with 45 routes |

## 1–2 · Database

Create the project, then apply the schema from a machine that has the direct
(session pooler) connection string:

```bash
DATABASE_URL="postgresql://postgres.<ref>:<password>@aws-0-<region>.pooler.supabase.com:5432/postgres" pnpm db:bootstrap
```

`db:bootstrap` detects a Supabase database and skips the local shim, which
exists only to fake `auth.uid()` on a plain PostgreSQL. `--reset` is refused
against Supabase.

## 3 · Auth

No configuration beyond the keys: sign-in is email + password through
`@supabase/ssr`. Turn **off** public sign-ups in Authentication → Providers;
this app creates its two accounts from the server and has no sign-up screen.

## 4, 6, 7 · Storage

```bash
pnpm preflight --create-buckets
```

Two private buckets: `attachments` (uploads and signatures) and `thumbnails`.
No public bucket exists, and no policy on `storage.objects` is needed because
every read is a short-lived signed URL issued by a server action that has
already checked permissions.

## 8–9 · The two accounts

```bash
pnpm account:create --role owner  --email tu@correo.com     --username tu-usuario --password '…' --name 'Tu nombre' --monthly 300
pnpm account:create --role client --email cliente@correo.com --username cliente    --password '…' --name 'Cliente'
```

The OWNER run also creates the workspace, the catalogues, the agreement and the
75 €/week rate. Order matters: the CLIENT joins the workspace the OWNER made.

## 10 · pg_cron

Applied by migration `0022`. Verify:

```sql
select jobname, schedule from cron.job;
```

Four jobs: weekly period generation, income expectations, notifications, and
notification retention. All are idempotent SQL functions; the scheduler holds no
business logic.

## 11 · Vercel Cron

`vercel.json` schedules `/api/cron/storage-cleanup` daily at 03:20 UTC and
`/api/cron/copia` (the backup to Vercel Blob) on Mondays at 02:40 UTC. The
route authenticates with `CRON_SECRET` in constant time and returns 401
otherwise. It removes the object first and marks the row second, so a failure
leaves a file to retry rather than a row pointing at nothing.

## 12 · Connection pooling

Serverless functions come and go, so the app must talk to the **transaction
pooler** (port 6543), not to PostgreSQL directly:

```
DATABASE_URL="postgresql://postgres.<ref>:<password>@aws-0-<region>.pooler.supabase.com:6543/postgres"
DATABASE_POOL_MAX="2"
```

Every query already runs inside a single transaction that impersonates the user
(ADR-014), which is exactly what transaction-mode pooling supports. Migrations
are the exception: run them against the session pooler (port 5432).

## 13 · Environment variables on Vercel

| Variable | Scope | Note |
|---|---|---|
| `NEXT_PUBLIC_SUPABASE_URL` | all | |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | all | |
| `SUPABASE_SERVICE_ROLE_KEY` | server | never `NEXT_PUBLIC_` |
| `DATABASE_URL` | server | transaction pooler; any `sslmode=` in it is ignored |
| `DATABASE_SSL_CA` | server | **required**, set on 2026-09-17: the Supabase CA as PEM (`Supabase Root 2021 CA`, sha256 `80:70:25:AD:50:D4:ED:21:9D:2C:9C:7D:29:9C:00:4F:82:4E:B0:0C:F7:F6:5A:FE:F6:07:D0:7B:72:E6:CA:FA`; Project Settings → Database → SSL configuration → Download certificate). The app refuses to start against a remote database without it and never falls back to an unverified connection |
| `DATABASE_POOL_MAX` | server | `2` |
| `CRON_SECRET` | server | `openssl rand -hex 32` |
| `NEXT_PUBLIC_APP_NAME` | all | optional |
| `LOG_LEVEL` | server | `info` |
| `BLOB_READ_WRITE_TOKEN` | server | the private Vercel Blob store `anotador-copias` (fra1), set by connecting the store to the project. Without it the weekly backup and «Hacer una copia ahora» report that copies are not configured; nothing else depends on it |
| `VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY` / `VAPID_SUBJECT` | server | optional; `npx web-push generate-vapid-keys`. Without them no push is sent and the opt-in control is hidden |

`AUTH_PROVIDER` and `STORAGE_PROVIDER` must not exist in production. The
environment schema rejects their development values there, and the modules
behind them refuse to load.

Preview deployments must point at a **separate** Supabase project. A preview
sharing production credentials is the one mistake this setup cannot detect for
you.

## 13b · Migrations 0048 and 0049 (2026-09-15)

Applied through the Supabase MCP `apply_migration`, in order, with the
advisor read afterwards. Both are additive; they drop the four RPC overloads
that took a signature/file path and replace them with ticket-based ones, so
the application and the database must move together (the RPC↔TypeScript
contract test guards the pairing). On 2026-09-15 production had 0 rows in
`payment_confirmations`, `attachment_versions` and `payment_proposals`, so
the data migrations in 0048 touch nothing there.

**Applied on 2026-09-16**, in order, each `{"success":true}`; the ledger
`supabase_migrations.schema_migrations` now ends `0048`, `0049`, `0050`.

## 13c · Migration 0050 (2026-09-16, V1 lockdown)

`0050_v1_lockdown_and_locks` — applied to production on 2026-09-16 through
the same MCP, after 0048 and 0049. Additive, no data change:

- revokes `EXECUTE` from `public`, `anon` and `authenticated` on the eight
  dormant functions (`propose_payment`, `accept_payment_proposal`,
  `reject_payment_proposal`, `cancel_payment_proposal`, `create_invitation`,
  `list_invitations`, `redeem_invitation`, `inspect_invitation`) and all
  privileges on `payment_proposals`, `client_payment_proposals` and
  `invitations`; `service_role` keeps them for backup and restore;
  `mark_viewed` accepts only `confirmation_request` and `publication`;
- `app.lock_payment_periods` locks every week a payment touches in
  `(starts_on, id)` order before any allocation is written, from
  `reallocate_payment`, `app.record_payment_core`, `record_refund` and
  `void_payment` (deadlock under concurrent reallocation, reproduced 19/20 →
  0/20);
- `register_push_subscription` / `remove_push_subscription` (`SECURITY
  DEFINER`, `search_path = ''`, `auth.uid()` + ACTIVE membership) replace the
  direct upsert, which RLS refused when an endpoint changed hands;
- `billing_period_balances`, `client_billing_periods` and
  `client_monthly_summary` aggregate each week once (same expression as
  `app.period_allocated`; 77 ms → 8.6 ms on 155 weeks, equivalence test).

Verified after applying: 0 tables without RLS or policy, 0 functions callable
by `anon`/PUBLIC, 0 `SECURITY DEFINER` functions without a pinned
`search_path`, both buckets private, four pg_cron jobs active, mode `NORMAL`.
The advisor's `authenticated_security_definer_function_executable` warning
lists the 57 application RPCs: intentional — every one checks `auth.uid()` and
the membership itself (SECURITY.md §1).

## 13d · Migration 0051 (2026-09-16, confirmations)

`0051_confirmation_dies_with_the_money` — additive: one column
(`payment_confirmation_requests.payment_refunded_minor`, default 0), one
helper (`app.confirmation_payment_changed`), and the confirmation functions
redefined to use it; `record_refund` now revokes pending requests. Production
has 0 requests, so the default touches nothing. Apply through the MCP after
0050, then `pnpm preflight` (which now also checks «database TLS»: set
`DATABASE_SSL_CA` on Vercel **before** deploying this code, or the app refuses
to connect).

## 13e · Migration 0052 (2026-09-17, convergence to the baseline)

`0052_converge_to_baseline` — the forward migration that makes the legacy
database equal to `supabase/baseline/` (docs/SQL_REWORK_CHANGELOG.md): drops
the dormant proposal/invitation surface and the dead helpers (refuses if any
row exists), removes three redundant indexes, renames the covering FK indexes
deterministically, makes `currency` explicit, rewrites the 47 policies to the
once-per-statement membership form, re-declares every grant from the model
(sessions read the money tables, never write them), installs the set-based
`plan_payment_allocation` / `coverage_summary` / `month_summary` and the
faster CLIENT views, and adds `app.schema_version()`. Apply through the MCP
after 0051, then `pnpm preflight`: «schema version» must answer
`v1.0-2026-09-16` and «critical grants» must pass.

**Applied on 2026-09-17** (0051, then 0052; ledger 56 rows), verified with the
same queries the preflight runs, data unchanged, option-B and refund smokes
inside a rolled-back transaction all green; deployed to Vercel the same day
(docs/FINAL_V1_AUDIT.md, docs/V1_FINAL_STATUS.md).

## 13f · Migration 0053 and the September reset (2026-09-17)

`0053_anchored_periods` — billing periods become an arithmetic grid on
`agreements.starts_on` (`starts_on + 7·n`, no Monday, no end date):
`app.period_index/period_start/period_bounds/is_period_start`, the generator
walks the grid and only materialises periods that have started, a trigger
refuses any off-grid row, `week_start` is dropped, `month_key` is the month
of `starts_on` (kept by trigger), `set_agreement_rate` accepts only a future
period start, the period cron runs daily, `app.schema_version()` answers
`v1.1-2026-09-17`. Apply through the MCP after 0052.

Then, once, the maintenance script
`supabase/maintenance/2026-09-17_reset_to_september.sql` (not a migration:
it is data, and it is idempotent). It removes the trial data (every period,
allocation, payment, ledger transaction and confirmation created while
testing, including the 5 000 € one), keeps the six historical payments of
July (300 €) and August (300 €) as settled money, sets the grid anchor to
`2026-09-01` with a single 75 € rate, materialises the started periods and
checks the result before committing (`raise` on any deviation; `data.reset`
audit event only when it removed something). A second run changes nothing.
After it, `pnpm preflight`: «schema version» must answer `v1.1-2026-09-17`.

## 13g · Migration 0054 and the monthly history (2026-09-18)

`0054_monthly_installments_and_extras` — the agreement becomes monthly:
each month owes its rate, split into four installments (1–7, 8–14, 15–21,
22–end of month; `app.installment_*`, exact cent split), the rate changes
from the first of a month not started, and the CLIENT may add a voluntary
extra when signing (`payments.extra_minor`, ledger source `EXTRA`, one
mirror row per part, explicit base/extra refunds, voids reverse both).
`app.schema_version()` answers `v1.2-2026-09-17`. Apply through the MCP
after 0053.

Then, once, `supabase/maintenance/2026-09-17_monthly_history.sql` (data,
idempotent): the agreement starts on 1 July 2026 at 300 €/month, July,
August and September get their four installments, and `settle_history`
applies the six historical payments to July and August (300 € / 300 € paid,
with real allocations). Non-historical payments, the ledger and the balances
are asserted unchanged; any deviation raises and rolls back. A second run
changes nothing. After it, `pnpm preflight`: «schema version» must answer
`v1.2-2026-09-17`.

## 13h · Migrations 0055 and 0056: read-only views, the consolidated schema (2026-09-18)

`0055_views_are_read_only` — **applied to production on 2026-09-18.** The seven
views 0054 recreated had received ALL privileges for `authenticated` from
Supabase's default ACLs (`client_payment_refunds` is auto-updatable and runs
as its owner, so a signed-in CLIENT could have written refund rows through
it). Pure REVOKE, no data touched; verified afterwards: no view carries
anything beyond SELECT for sessions, nothing for anon.

`0056_schema_consolidation` — **applied to production on 2026-09-18** after a
full dry run inside a rolled-back transaction, with every financial table's
md5 identical before and after. `supabase/migrations/0001`–`0054` and
`supabase/baseline/` became `supabase/schema/` (supabase/SCHEMA.md). For a
database that already exists this migration adds the last two foreign-key
indexes, drops one redundant index (`attachment_versions_lookup`) and two
dead functions (`app.is_installment_start`, `create_income_expectations`,
whose no-op cron job it unschedules), rewrites the `job_runs` policy to one
membership check per statement, grants service_role on the seven views, and
replaces `monthly_series` and `agreement_health` with bodies that return the
same figures with one aggregate per installment (4.8× and 5.6× faster on the
ten-year dataset, docs/SQL_PERFORMANCE.md). It ends with
`app.schema_version()` = `v1.3-2026-09-18`. Nothing in it reads or writes a
row of data; it was proven on the legacy chain (legacy + 0055 + 0056 ==
`supabase/schema`, 0 differences, identical golden snapshot) and production's
catalogue was compared read-only against the canonical build before and
after. After it: `app.schema_version()` = `v1.3-2026-09-18`, three cron
jobs, the ledger at 60 rows ending in `0056_schema_consolidation`, every
preflight database check green when run through the MCP (the script itself
needs the production `DATABASE_URL`, which lives only on Vercel), invariants
at zero rows, and production's catalogue equal to `supabase/schema` up to the
comment lines the MCP strips from function bodies.

## 13i · Migration 0057: the month's rate is the month's (2026-09-19)

`0057_month_rate_of_the_month` — **applied to production on 2026-09-19** (see
§13j for the checks). `month_summary`
looked the rate up across every agreement of the workspace ordered by start
date, so an earlier, paused agreement lent its rate to the figure the home
screen labels «Acuerdo mensual». The migration changes only the `v_rate`
lookup — the rate is now the one of the agreement whose installments the
month holds, or, before any exist, of the newest agreement that is not ended —
and moves `app.schema_version()` from `v1.3-2026-09-18` to `v1.4-2026-09-18`.
**It contains no DML at all**: every amount in the summary comes from the
installments themselves and is untouched.

Blocked on the Supabase MCP connector: production is reachable only through
it (the production `DATABASE_URL` lives only on Vercel), and the session of
2026-09-19 did not have it. Check `session_connectors_status` first.

Verified locally on 2026-09-19, before applying anywhere:

- the function body is **byte-for-byte identical** to the one already folded
  into `supabase/schema/09_read_models.sql` (160 lines);
- on a copy rebuilt at the pre-0057 state, with an older PAUSED agreement at
  50,00 € and the live one at 75,00 €, the summary answered `rate_minor` 5000
  for July, August and September; after the migration, 7500. **Nothing else
  moved**: the md5 of all 27 tables carrying amounts is identical before and
  after, and so is every other field of the summary;
- `db:compare` against a `db:reset` build shows no real difference (the one
  `schema_migrations` grant it reports is an artefact of creating the ledger
  table by hand in the rehearsal, after the blanket grant in `10_security.sql`
  had already run);
- applied inside a transaction and rolled back, the database returned to
  v1.3 and the old lookup: it is transactional and reversible.

The normalised fingerprint of `month_summary` after 0057 is
`91f2e5f0d2b0e7fbc4b4132f2982b2c7`, identical on the canonical build and on
the post-migration rehearsal.

**How to apply and check it:**
`supabase/maintenance/2026-09-19_post_0057_checks.sql` holds the whole
sequence, each block runnable on its own and every block but the apply step
read-only: take the before picture (block B), dry-run inside a rolled-back
transaction, apply through `apply_migration`, then run block A (ledger,
schema version, fingerprint, grants), block B again (July/August/September
amounts unchanged and the rate now coming from the right agreement) and
block C (the ten financial invariants, all zero rows). Every block was run
against the local rehearsal on 2026-09-19 and returns what it claims.

## 13j · 0057 and 0058 applied; production at v1.5 (2026-09-19)

Both were applied through the Supabase MCP on 2026-09-19, strictly in order,
each verified before the next:

- **0057** — before-picture of July/August/September taken (block B of
  `supabase/maintenance/2026-09-19_post_0057_checks.sql`); applied; then block
  A (ledger `0057_month_rate_of_the_month`, `app.schema_version()` =
  `v1.4-2026-09-18`, normalised `month_summary` fingerprint
  `91f2e5f0d2b0e7fbc4b4132f2982b2c7` = canonical, grants
  `authenticated,service_role`), block B again (every figure identical:
  30000/30000/30000 for July and August, 30000/0/0 for September) and block C
  (ten invariants, all zero rows).
- **0058** — `0058_shared_receipt_and_client_overdue`; afterwards
  `app.schema_version()` = `v1.5-2026-09-19`, ledger at 62 rows ending in
  0058, `payment_receipt_links` with RLS and one policy, sessions holding
  SELECT only on it, `receipt_by_token` / `receipt_payload` /
  `claim_notifications_to_push` / `run_notification_jobs` granted to
  `service_role` alone, `INSTALLMENT_OVERDUE` in `notification_type`,
  `notifications.pushed_at` present, nothing callable by `anon`, the three
  cron jobs unchanged, and the whole catalogue compared against the canonical
  build (functions comment-normalised, views, columns, indexes, policies,
  triggers, grants, enum): equal, apart from Supabase's own extension
  functions and storage/cron triggers.

Money did not move: July 300/300, August 300/300, September 300/0; balances
Efectivo 325,00 € and PayPal 275,00 € before and after.

The rehearsal that backs it: a database built from `supabase/schema` as it
was at 0056 (commit `479b3be`), with 0057 and then 0058 applied through
`psql -1`, compared with a clean `pnpm db:reset` of the Fase 2 tree —
0 differences, golden snapshot byte-identical and equal to
`golden.lock.json`.

The first `run_notification_jobs()` after 0058 (07:00 Europe/Madrid) will
write one `INSTALLMENT_OVERDUE` inbox row for the CLIENT for the installment
08–14 September (ended within the seven-day window, still owing 75,00 €); the
`/api/cron/avisos` route at 07:10 claims it for push.

**Web Push enabled on 2026-09-19 (evening):** `VAPID_PUBLIC_KEY`,
`VAPID_PRIVATE_KEY` (sensitive) and `VAPID_SUBJECT`
(`https://anotador-pagos-v3.vercel.app`) were set on Vercel production and
`621fd5d` redeployed (`anotador-pagos-v3-c5d8ump5m`). The pair was generated
locally with `web-push` and validated offline (a signed VAPID request against a
dummy subscription, nothing sent); the private key lives only in Vercel. There
were 0 push subscriptions at that moment, so nothing could reach a device
until a person opts in from Ajustes (OWNER) or Perfil (CLIENT), where the
toggle now appears. For local development generate your own pair with
`npx web-push generate-vapid-keys` (`.env.example`).

## 13k · Migration 0059: days not charged (2026-09-24)

`0059_day_cancellations` adds `day_cancellations` + `day_cancellation_lines`,
`billing_periods.cancelled_minor`, the `CANCELLED` installment status and
three notification types, the functions `day_cancellation_preview`,
`request_day_cancellation`, `confirm_day_cancellation`,
`withdraw_day_cancellation` and `annul_day_cancellation`, and rewrites
`ensure_billing_periods` (a voided installment is never regenerated),
`run_notification_jobs` (pauses and pending tickets silence overdue notices;
the OWNER is told whether or not the report is published; no «sin publicar»
for history-settled or fully cancelled installments), `coverage_summary`,
`agreement_health`, `month_close_checklist`, `app.receipt_payload`,
`mark_viewed` and `app.billing_status`. It contains **no DML**: no row of
production changes until a ticket is signed. Version v1.5 → v1.6-2026-09-24.

Proven locally: DB_A (the v1.5 schema + 0059) and DB_B (`db:reset` of the new
schema) compare with 0 differences; the golden snapshot is unchanged.

Order: apply 0059 through the MCP (`apply_migration`, name
`0059_day_cancellations`), check `app.schema_version()` = `v1.6-2026-09-24`,
the grants on the two new tables (`authenticated` SELECT only, nothing for
`anon`), then deploy `main`. The app before 0059 keeps working against it (no
signature it calls changed); the app after 0059 needs it.

## 13l · Migration 0060: notices, reminders, end of the agreement (2026-09-24)

`0060_notices_reminders_and_agreement_end` adds five notification types
(`INSTALLMENT_DUE_SOON`, `PAYMENT_NOTICE_SUBMITTED`, `PAYMENT_NOTICE_DISMISSED`,
`AGREEMENT_ENDED`, `AGREEMENT_REOPENED`), `agreements.ended_at` and
`end_reason`, the table `payment_notices` (RLS: both sides SELECT, no direct
writes), and the functions `client_payment_methods`, `submit_payment_notice`,
`resolve_payment_notice`, `dismiss_payment_notice`, `agreement_settlement`,
`end_agreement` and `reopen_agreement`. `run_notification_jobs` becomes
`run_notification_jobs(p_today date default null)` (the old no-argument
function is dropped; `pg_cron` calls it without arguments, which still
resolves). No DML. Version v1.6 → v1.7-2026-09-24.

Proven locally: DB_A (v1.6 + 0060) and DB_B (`db:reset`) compare with 0
differences.

Order: apply 0060 through the MCP (`apply_migration`, name
`0060_notices_reminders_and_agreement_end`), check `app.schema_version()` =
`v1.7-2026-09-24`, the grants on `payment_notices` (`authenticated` SELECT
only), run `supabase/maintenance/2026-09-24_read_history_reminders.sql`
(marks read the eight «semana sin publicar» of July and August, settled from
the history), then deploy `main` with `BLOB_READ_WRITE_TOKEN` set.

**Done 2026-09-25 (00:22 CEST).** 0060 applied through the MCP (comment-stripped
copy, rehearsed first on a v1.6 build: code identical line by line); ledger 64,
`app.schema_version()` = `v1.7-2026-09-24`; `payment_notices` SELECT for
`authenticated` only, nothing executable by `anon`; six new function bodies
hash-identical to the local build, the four with inline comments differ only
by those. Maintenance script marked the 8 July–August reminders read. Smoke
test (rolled back): `run_notification_jobs()` from the cron, settlement to
30 Sep = 225,00 € owed. `main` a7b928d deployed (`dpl_45viWLQtZhpbqkm7tCqzVhdrSj3W`),
no runtime errors.

**Done 2026-09-26.** 0061 (`cuota` wording) and 0062 (audit 2026-09-26)
applied through the MCP; ledger 66, `app.schema_version()` = `v1.9-2026-09-26`.
Production compared with a `db:reset` build of `main`: the normalised
fingerprint of all 469 functions, views and policies is identical
(`99f1657b978de9d9920b5987c34ea6bb`); invariants 0; `payment_notices_open_unique`
present; nothing executable by `anon`. `main` 9da34d3 deployed
(`dpl_AfTmBNWNQzj36JvreFATKYbPc9U6`); the login refuses `next=/%5Cevil.example`
in production; no runtime errors.

**Done 2026-09-26 (evening).** 0063 applied through the MCP; ledger 67,
`app.schema_version()` = `v1.10-2026-09-26`. Normalised fingerprint of all
functions, views and policies identical to a `db:reset` build of `main`
(`abc723fbacf2a34492361d70e7440cbb`); invariants 0; nothing executable by
`anon`. `main` d564021 deployed (`dpl_EpmttMXhtrDzDiqdk66XN4SD7qCv`): cards
with breakdown bar, unread count in title and app icon, CLIENT status line,
haptic signature, AA contrast. New service worker served; no runtime errors.

**Done 2026-09-26 (later).** `main` 249baa7 deployed (`dpl_5FL1o3bZMrN4qNwpeaXomGcHNru1`):
«Transferir entre cuentas» removed from the interface; `/finanzas/transferencias/nueva`
answers 404 in production. No migration; database still `v1.10-2026-09-26`. No runtime errors.

## 13m · Migration 0064: payment-day notices (2026-09-27)

The OWNER asked for phone notifications in a friendlier tone, with the amount
the CLIENT has to pay and the CLIENT's name on the OWNER's side. The copy is
application code (`src/modules/push/payload.ts`, context gathered in
`send.ts`); the migration only changes which notices `run_notification_jobs()`
writes and when:

- new `PAYMENT_DAY` (enum value) to both sides on the day after an
  installment ends, once per installment, if it still owes;
- `INSTALLMENT_OVERDUE` and `PAYMENT_OVERDUE` start the day after that; the
  OWNER's carries `first` so only the first of each installment is pushed;
- none of the payment reminders while a «ya te he pagado» is open
  (`app.agreement_has_open_notice`, service role only);
- `app.schema_version()` → `v1.11-2026-09-27`. No DML.

Proven locally: DB_A (v1.10 schema + 0064) and DB_B (`db:reset`) compare with
0 differences; `golden.lock.json` unchanged. Order: migration first, then the
deploy (the app would work against v1.10 too — the cron only asks for a type
that does not exist yet — but `/salud` would report the version gap).

**Done 2026-09-27.** 0064 applied through the MCP after a rolled-back dry run;
ledger 68, `app.schema_version()` = `v1.11-2026-09-27`. The normalised bodies
of `run_notification_jobs` and `app.agreement_has_open_notice` hash equal to
the local build; neither executable by `anon` or `authenticated`. Rolled-back
simulation on production data: 28 Sep → two OWNER overdue rows with
`first=false` (inbox only); 30 Sep → CLIENT «mañana»; 1 Oct → `PAYMENT_DAY`
to both; 2 Oct → first OWNER overdue + CLIENT overdue. `main` bb8cd81 deployed
(`dpl_3aMYDri6bznQjf5w7dwvnUGbWEmY`); no runtime errors.

## 14 · Deploy

```bash
vercel --prod
```

Node 22, `pnpm build`, no custom build command. After the first deploy, run
`pnpm preflight` with the production variables loaded and read every line.

## Rollback

The app is stateless; a Vercel rollback is one click and takes no data with it.
Migrations are forward-only by design (nothing financial is ever destroyed), so
a bad migration is corrected with another migration, not with a down step. If
the schema itself must go back, restore the database (see RECOVERY.md) and
redeploy the matching commit.
