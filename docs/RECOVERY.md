# RECOVERY

Three independent ways back: the database itself, a backup the OWNER can read
without this application, and a scripted round trip that puts one back. The
second exists because the first depends on a vendor still being there; the
third exists because a backup nobody has restored is a hope, not a backup.

## 1. Restore the database

Supabase keeps daily backups (Pro adds point-in-time recovery). The procedure
below is the same one used in the drill, and it works against any PostgreSQL 16.

```bash
# 1 · take a copy (or download Supabase's)
pg_dump "$DATABASE_URL" -Fc -f anotador.dump

# 2 · restore into an empty database
createdb anotador_restore
pg_restore -d anotador_restore --no-owner --no-privileges anotador.dump

# 3 · prove the copy is whole before trusting it
DATABASE_URL="postgresql://…/anotador_restore" pnpm preflight
```

`preflight` re-reads the migration ledger, checks that every table still has RLS
and at least one policy, and checks that the two accounts and the agreement
survived. Then compare the money against the source:

```sql
select (select count(*) from public.payments)                    as payments,
       (select coalesce(sum(amount_minor), 0) from public.payments)       as paid_minor,
       (select count(*) from public.payment_allocations)         as allocations,
       (select coalesce(sum(amount_minor), 0) from public.finance_entries) as ledger_minor,
       (select coalesce(sum(balance_minor), 0) from public.account_balances) as balances;
```

`account_balances` is a view over the ledger, so if it agrees with the source
the functions and views came back too, not only the rows.

### Drill result (2026-08-26, development)

Dumped the development database (419 KB), restored it into a fresh one and ran
both checks. `preflight`: 29 migrations recorded, 41 tables with RLS and
policies, one OWNER and one CLIENT, agreement linked. Aggregates, source vs
restore:

```
payments 5 · paid 37500 · allocations 7 · entries 17 · ledger 121697 · balances 121697
payments 5 · paid 37500 · allocations 7 · entries 17 · ledger 121697 · balances 121697
```

Identical. The drill has **not** been run against a Supabase backup, because
there is no Supabase project yet (DEPLOYMENT.md).

## 2. The OWNER's backup export

`Informes → Descargas → Copia de seguridad` produces a ZIP that needs nothing
but a text editor:

```
README.json                      what this is, when, and which tables
data/*.json                      one file per table, amounts in minor units
csv/movimientos.csv              the ledger, in euros, for a spreadsheet
csv/pagos.csv                    payments, in euros
attachments/manifest.json        every file with its sha256, size and path
```

It includes the payment confirmations — the frozen snapshot, what was accepted,
and the signature's storage path and `sha256` — but never the confirmation
tokens, whose hashes stay in the database.

Recommended rhythm: one after each monthly close. It is the only copy that does
not depend on Supabase existing.

### What the ZIP does not contain

The **file contents**. Attachments and signatures live in Storage; the ZIP
carries their paths and hashes so a separate copy of the bucket can be verified
against it, file by file. A restore that has the ZIP but not the bucket loses
the images and the signature drawings; every figure, allocation and confirmation
record survives.

`pnpm backup` (§3) has no such gap: it downloads the objects too.

Every table in `public` is either in the ZIP or listed with a reason in
`src/modules/exports/backup-tables.ts`; `backup-coverage.test.ts` fails when a
new table is in neither list.

## 3. The scripted backup, and putting it back

```bash
pnpm backup ./copia-2026-09-06          # every row, every file
pnpm backup ./copia --data-only         # rows only, when the bucket is copied elsewhere
```

It writes `backup.json` — every base table read from the catalogue, so a
migration that adds a table cannot silently stop being copied — and one file per
object under `files/`, named by its `sha256` and refused if that hash disagrees
with the one the database recorded. The invariants (§below) run first, and a
failure is reported without stopping the copy: a broken database is exactly the
one worth copying before anything else is touched.

It contains everything, including the confirmation snapshots. **Keep it
encrypted.**

### Restoring it

`auth.users` belongs to Supabase and its rows do not move between projects, so
the destination supplies the identities and the backup supplies everything else.
Create them first, with the same emails:

```bash
DATABASE_URL=… pnpm db:bootstrap
DATABASE_URL=… pnpm account:create --role owner  --email tu@correo.com     --username tu-usuario --password '…' --accounts-only
DATABASE_URL=… pnpm account:create --role client --email cliente@correo.com --username cliente    --password '…' --accounts-only

RESTORE_EMPTY_DATABASE=YES RESTORE_DATABASE_URL=… pnpm restore ./copia-2026-09-06
```

Every user identifier in the backup is rewritten onto the ones the destination
already has, matched by email, so a backup restores into a *different* project.
Then, in one transaction:

1. it refuses if any table already has a row;
2. it uploads the files, checking each hash again;
3. it drops the foreign keys and disables the business triggers — no insertion
   order satisfies every key, because `finance_transactions` and
   `income_expectations` reference each other;
4. it inserts, skipping generated columns and resetting the sequences;
5. it re-adds the foreign keys, which **validates every restored row**;
6. it runs every invariant, and rolls back — deleting the uploaded files —
   if one fails.

Nothing is written unless all of it is.

### The invariants

`scripts/invariants.ts` holds them as SQL, and they are the same ones
`tests/integration/invariants.test.ts` asserts: allocations never exceed their
payment, refunds never exceed the original, each account's balance equals its
remaining funding lots, every outflow is fully funded, no lot is over-consumed,
each period belongs to one month, one live publication per report, and every
table has RLS and a policy.

### The drill is a test (2026-09-15)

`tests/integration/recovery-drill.test.ts` does the whole round trip with
**real bytes** on every `pnpm test:integration` and in CI: two receipts and a
signature are uploaded and registered as the application does it; `pnpm
backup` copies them; the objects are deleted and the destination database is
created and migrated from scratch; the identities are recreated by email;
`pnpm restore` puts everything back; then the test checks the aggregates,
downloads every object and compares it byte for byte with the original and
with the `sha256` the database holds, issues and verifies a signed URL for
each, and asks RLS the same questions as before (the CLIENT sees the shared
receipt and not the private one; a stranger sees nothing). A second restore
into the same database is refused.

Before this, the backup could not have copied a file at all: it looked under
`attachments/attachments/…` (AUDIT_2026-09-15.md, B-1), and the seed
registered rows with no bytes. Both scripts now share the storage path rule
with the application (`scripts/storage-io.ts` → `src/shared/storage/paths.ts`).

Each run writes a `job_runs` row (`backup` in the source, `restore` in the
destination) so `/salud` shows when the last copy and the last drill happened.

### Drill result (2026-09-06, development)

Seeded, backed up, restored into an empty database. Source and restore:

```
payments 5 · paid 37500 · allocations 7 · entries 17 · ledger 121697 · balances 121697 · versions 6 · audit 26
payments 5 · paid 37500 · allocations 7 · entries 17 · ledger 121697 · balances 121697 · versions 6 · audit 26
```

Identical. CI repeats this drill on every push (`.github/workflows/ci.yml`,
job `recovery`), so this page cannot quietly stop being true. It has **not**
been run against a Supabase project, because there is none yet
(DEPLOYMENT.md).

## 4. What cannot be lost by accident

Nothing financial is ever hard-deleted: payments are voided or refunded,
allocations are reversed with a second row, weeks are voided, attachments are
soft-deleted and only purged after a grace period. A wrong click is undone with
another row, not with a restore. Restores are for lost infrastructure, not for
lost data.
