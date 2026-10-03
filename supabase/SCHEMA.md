# The canonical schema

`supabase/schema/` is the whole database of Anotador Pagos as it is today, in
eleven files by domain. It is the only place the schema is written. A fresh
database (a new machine, CI, every test run) is built from these files and
from nothing else; a database that already exists (production) reaches the
same state through the forward migrations in `supabase/migrations/`.

| File | What it holds |
| --- | --- |
| `01_extensions_and_types.sql` | extensions, the `app` schema, every enum and domain (`money_minor`, `currency_code`) |
| `02_core.sql` | workspaces, profiles, memberships, app settings, audit trail, notifications, push subscriptions, idempotency, rate limiting, operational mode, job ledger; the cross-cutting helpers (`app.is_owner`, `app.log_audit`, `app.claim_idempotency`, …) |
| `03_billing.sql` | the agreement, its monthly rate, pauses, payment methods, the installments (`billing_periods`) and the monthly grid (`app.installment_*`, `ensure_billing_periods`, `set_agreement_rate`) |
| `04_finance_ledger.sql` | accounts, sources, categories, double-entry transactions, FIFO funding lots, monthly closures |
| `05_payments.sql` | payments, allocations, refunds, voids, reallocation, the historical import, the CLIENT's extra on a payment |
| `06_confirmations.sql` | confirmation requests, the signed confirmation (with the optional extra), the statement wording |
| `07_weekly_reports_and_social.sql` | reports (draft, immutable published versions), comments, reactions |
| `08_attachments_and_storage.sql` | attachments with versions and per-link sharing, upload tickets, exports |
| `09_read_models.sql` | every view the screens read and the summary functions (month, coverage, series, extras, analytics) |
| `10_security.sql` | RLS on every table, every policy, every grant — decided here, never inherited |
| `11_operations.sql` | `app.schema_version()`, the preflight helpers, the pg_cron schedule |

Next to them, two lock files prove the schema is what it says it is:
`inventory.lock.json` (the catalogue a clean build produces, from
`pnpm db:inventory`) and `golden.lock.json` (the financial state the golden
story leaves behind, from `pnpm db:golden --stable`). CI rebuilds the schema
from scratch and compares against both.

## Building a database

```bash
pnpm db:reset       # drop public, build it from supabase/schema (local only; refuses a Supabase URL)
pnpm db:bootstrap   # empty database → build from the schema; existing one → apply the forward migrations it lacks
pnpm db:inventory   # the catalogue as JSON
pnpm db:compare a.json b.json [--allow rules.json]
pnpm db:golden [--years N] [--stable] [--no-snapshot]
```

The bootstrap keeps its own ledger, `public.schema_migrations`. A fresh build
records every forward migration the schema already includes
(`SCHEMA_INCLUDES_THROUGH` in `scripts/db-bootstrap.ts`) with the checksum
`schema`, so the bootstrap never tries to apply them and the preflight counts
them as applied. Production has a second ledger,
`supabase_migrations.schema_migrations`, written by the Supabase MCP when a
migration is applied there; the preflight and the health page read both.

## What the code checks

`src/shared/database/migrations.ts` holds three constants:
`SCHEMA_VERSION` (what `app.schema_version()` must answer),
`FIRST_FORWARD_MIGRATION` and `LATEST_MIGRATION`. `migrations.test.ts` fails
the build if they drift from the files; `pnpm preflight` and `/salud` compare
the database against them. A database built from the schema and one migrated
forward answer the same version, because the last forward migration sets it
and `11_operations.sql` declares it.

## Adding a change (a forward migration)

Every change to the database is written twice, in the same commit, and the
lock files prove the two agree:

1. **The forward migration**, `supabase/migrations/NNNN_<what>.sql`: what an
   existing database (production) runs. Additive, idempotent where it can be
   (`if not exists`, `create or replace`, `drop … if exists`), one transaction,
   and it ends by setting `app.schema_version()` to the new value.
2. **The schema**, `supabase/schema/`: the same final state written in place —
   the column in its table, the function in its domain file, the grant in
   `10_security.sql`, the version in `11_operations.sql`. Never a patch on a
   patch: the files read as if the database had always been this way.
3. Bump `SCHEMA_INCLUDES_THROUGH` (`scripts/db-bootstrap.ts`), `SCHEMA_VERSION`
   and `LATEST_MIGRATION` (`src/shared/database/migrations.ts`).
4. Regenerate the locks: `pnpm db:reset && pnpm db:inventory > supabase/schema/inventory.lock.json && pnpm db:golden --stable > supabase/schema/golden.lock.json`.
   The diff of the two locks in the pull request *is* the review of the change.
5. Prove the two writings agree before touching production: build one
   database with `pnpm db:reset`, another by applying the forward migration on
   a database at the previous version, and `pnpm db:compare` their inventories
   (0 differences) and `cmp` their golden snapshots.
6. Apply the forward migration to production through the Supabase MCP
   (`apply_migration`, name = the file stem) and run `pnpm preflight` against it.

### On Supabase, revoke what you did not grant

Supabase's default ACLs hand **ALL** privileges on every new table, view and
sequence to `anon`, `authenticated` and `service_role`, and EXECUTE on every
new function to `authenticated` and `service_role`. A migration that creates
or recreates a relation and then writes `grant select … to authenticated` has
removed nothing. Every forward migration that creates a relation ends with:

```sql
revoke all on public.<relation> from public, anon, authenticated;
grant select on public.<relation> to authenticated;        -- only if sessions read it
grant all on public.<relation> to service_role;
```

and every new function with `revoke all on function … from public, anon[, authenticated]`.
The preflight's *critical grants* check and `tests/rls/permissions.test.ts`
refuse a view that sessions can write or that anon can read; the local
compare cannot see those defaults, so the preflight must run against
production after every migration (0055 is the reason this paragraph exists).

## History

Production reached this state through fifty-four migrations
(`0001`–`0054`), then `0055_views_are_read_only` and
`0056_schema_consolidation`. The old files and the intermediate baseline
(`supabase/baseline/`, 2026-09-16) are archived in git under the tag
`legacy-sql-0001-0054`:

```bash
git show legacy-sql-0001-0054:supabase/migrations/0054_monthly_installments_and_extras.sql
git show legacy-sql-0001-0054:docs/SQL_CONSOLIDATION_MAP.md
```

They were never rebuilt into production and never will be: production keeps
its ledger as it is, and every future change is a forward migration.
`docs/SQL_REWORK_CHANGELOG.md` §F records how the consolidation was proven
(legacy chain + 0055 + 0056 == `supabase/schema`, 0 differences, identical
golden snapshot, and production's catalogue compared read-only against the
canonical build).
