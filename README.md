# Anotador Pagos · v3

Private web application for tracking weekly professional work, client payments
and personal finances. Two users: `OWNER` and `CLIENT`. UI in Spanish, code in
English.

Two fixed accounts, OWNER and CLIENT, both created from the server; there is
no sign-up and no invitation flow. What it does, end to end: the OWNER writes
and publishes a weekly report, records the CLIENT's payments after the money
has arrived (PayPal, cash, transfer — labels, never a gateway), sees week by
week what is covered, pending or paid twice, optionally asks the CLIENT to
sign a payment already recorded (evidence, never money), closes the month and
keeps their own expenses. The
CLIENT reads their weeks, a coverage calendar, their payments with receipts
and signatures, and signs when asked. Money received before the first week
recorded here is kept as history with exactly the precision known — a month,
not an invented day.

What it deliberately does not do: keep the OWNER's *other* income up to date.
There is no income form, no Twitch, no expectations, no income-source
catalogue in the interface (BUSINESS_RULES BR-80). The CLIENT's PayPal
payments are payments like any other.

v3 merged two earlier codebases ([CHANGELOG_V3](docs/CHANGELOG_V3.md)); the
schema is `supabase/schema/` (11 files by domain, [SCHEMA](supabase/SCHEMA.md));
`supabase/migrations/` holds only the forward migrations a database that
already exists needs to reach that state; the fifty-four migrations production
went through are archived under the git tag `legacy-sql-0001-0054`
([SQL_REWORK_CHANGELOG](docs/SQL_REWORK_CHANGELOG.md) §F). The
final hardening pass is written up in [AUDIT_2026-09-15](docs/AUDIT_2026-09-15.md)
and the V1 closing in [PROJECT_STATUS](docs/PROJECT_STATUS.md).

**The specification lives in [`docs/`](docs/)** — start with
[PRODUCT_SPEC](docs/PRODUCT_SPEC.md), [BUSINESS_RULES](docs/BUSINESS_RULES.md)
and [DATA_MODEL](docs/DATA_MODEL.md). Architectural decisions are in
[`docs/adr/`](docs/adr/). Current state: [PROJECT_STATUS](docs/PROJECT_STATUS.md).

## Running it

```bash
pnpm install
cp .env.example .env.local          # fill in, or use the development providers
pnpm check:env                      # says what is still missing, before anything runs
pnpm db:bootstrap                   # apply migrations to DATABASE_URL
pnpm account:create --role owner  --email tu@correo.com     --username chosky --password '…' --name 'Nombre'
pnpm account:create --role client --email cliente@correo.com --username cliente   --password '…' --name 'Cliente'
pnpm dev
```

Without credentials the app serves `/configuracion`, which lists what is
missing, rather than throwing from whichever route was asked for first.

`pnpm db:seed` builds a realistic development dataset instead (never in
production). Without Supabase credentials, set `AUTH_PROVIDER=local` and
`STORAGE_PROVIDER=filesystem` in `.env.local` to run everything against a plain
local PostgreSQL — see [ADR-014](docs/adr/014-direct-postgres-access.md).

## Deploying it

[DEPLOYMENT](docs/DEPLOYMENT.md) is the runbook and says exactly which steps are
still blocked on credentials. [SMOKE_TEST](docs/SMOKE_TEST.md) is the fifteen
minutes to spend on a fresh deployment, and [RECOVERY](docs/RECOVERY.md) is how
to get the data back.

```bash
pnpm preflight                      # checks a deployment against the real services
```

## Backing it up

```bash
pnpm backup ./copia-2026-09-06      # every row and every file, hashes verified
RESTORE_EMPTY_DATABASE=YES RESTORE_DATABASE_URL=… pnpm restore ./copia-2026-09-06
```

The restore refuses a database that already has rows, re-checks every financial
invariant before committing, and rolls back — files included — if one fails. CI
runs the whole drill on every push, so [RECOVERY](docs/RECOVERY.md) cannot
quietly stop being true.

## Importing history

Money received before this installation's first week goes in through a JSON
file and the same database function the app uses — never by hand:

```bash
pnpm tsx scripts/import-history.ts ./imports/historial.json --dry-run
pnpm tsx scripts/import-history.ts ./imports/historial.json
```

`scripts/history.example.json` is the format. Each payment has a stable
`reference`, an amount, a method, and either a `date` or only a `month`
(`monthTotal: true` when the amount is the month's total by that method and
the individual payments are not known). The script classifies every line as
`YA EXISTE`, `EXISTE PARCIAL`, `DISCREPANCIA` or `NO EXISTE` before writing,
stops on any discrepancy, and is a no-op when run twice. `imports/` is
ignored by git.

## Checks

```bash
pnpm check                          # lint · typecheck · unit (+ dom) · build
pnpm test:integration && pnpm test:rls
pnpm test:e2e
```

Integration and RLS suites run against a real PostgreSQL 16
(`TEST_DATABASE_URL`) rebuilt from the migrations; E2E seeds the development
database and drives Chromium desktop and WebKit iPhone. The integration
suite includes the recovery drill with real bytes (backup → destroy → restore
→ byte-for-byte check, `tests/integration/recovery-drill.test.ts`), a
property test over random money operations, and the RPC↔TypeScript contract
check.

`pnpm package` writes `deliverables/anotador-pagos-v1-final.zip` and refuses if any
value from `.env.local` appears in a file that was about to go in.

## This app does not move money

It records payments the OWNER has already received. PayPal, cash and transfer
are labels, not integrations: there is no gateway, no checkout and no card
handling anywhere, and there should never be one.
