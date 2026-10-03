# SQL consolidation · 2026-09-18

The report the consolidation was asked for, in its fourteen points. The
procedure and the proof are in `docs/SQL_REWORK_CHANGELOG.md` §F; the layout
and the day-to-day rules in `supabase/SCHEMA.md`; the deployment steps in
`docs/DEPLOYMENT.md` §13h; the measurements in `docs/SQL_PERFORMANCE.md`.

1. **SQL files before:** 65 — 54 migrations (`supabase/migrations/0001`–`0054`,
   production's history) and 11 baseline files (`supabase/baseline/`) standing
   for 0001–0052, with 0053–0054 applied on top of both. Two ways to build a
   database, kept equal by a CI job.
2. **SQL files after:** 13 — `supabase/schema/01`–`11` (the whole database, by
   domain) and two forward migrations (`0055_views_are_read_only`,
   `0056_schema_consolidation`). One way to build a database; the forward
   files are the delta for a database that already exists.
3. **Why this structure:** the eleven domains are the ones the application is
   organised by (core, billing, ledger, payments, confirmations, reports,
   attachments, read models, security, operations), each file readable top
   to bottom as the final state of its objects; security is one file so every
   grant and policy is decided in one place; operations holds the only thing
   that changes every release (`app.schema_version()`, cron). Forward
   migrations stay because production cannot be rebuilt: every change is
   written once as a migration (for production) and once in the schema (for
   everyone else), and the two lock files (`inventory.lock.json`,
   `golden.lock.json`) plus CI prove they agree.
4. **Dead SQL found and removed:** `app.is_installment_start(date)` (nothing
   read it), `public.create_income_expectations()` and its cron job (a no-op
   since 0038), the index `attachment_versions_lookup` (the unique index read
   backwards), and the `db:reset:legacy` / `db:push` scripts. Everything else
   in the final catalogue is referenced by the application, a view, a policy,
   a trigger, a cron job or another function. Kept although unused by V1,
   because dropping them is a production DROP of data-bearing objects:
   `income_expectations`, `recurring_income_rules`, the
   `finance_transactions.income_expectation_id` column and
   `record_income(p_expectation_id)`, plus the enum values the retired
   proposals used. All empty in production; a later migration may remove them.
5. **Optimisations:** `monthly_series` and `agreement_health` aggregate each
   installment once instead of calling `app.period_allocated` three or four
   times per row; the payments page joins allocation and refund totals once
   per payment instead of four `app.payment_*` calls per row; the «sin
   asignar» filter, the home page's and `/salud`'s unallocated counts and the
   workbook export use the same inline expression. The `job_runs` policy
   evaluates one membership check per statement. Two foreign keys got their
   index. Nothing was rewritten to save lines.
6. **Measured (ten-year dataset, 527 installments, 550 payments):**
   `monthly_series` 6.66 → 1.40 ms; `agreement_health` 8.11 → 1.46 ms;
   payments page 6.27 → 0.94 ms execution (planning 4.8 → 0.7 ms); the
   unallocated count 37.6 → 5.3 ms. Same rows in every case.
7. **Security:** the seven views 0054 recreated were writable by
   `authenticated` in production (Supabase's default ACLs; one of them,
   `client_payment_refunds`, is auto-updatable and runs as its owner) —
   revoked by 0055, applied to production the same day and verified; the
   preflight and the RLS suite now refuse any view sessions can write or anon
   can read. Every SECURITY DEFINER function pins `search_path = ''`; nothing
   is callable by anon or PUBLIC; sessions keep SELECT only on money tables;
   the CLIENT views stay owner-evaluated on purpose (their membership filter
   is inside). Nothing became less restrictive.
8. **Old database vs new database:** DB_A = the 54 legacy files + 0055 + 0056
   replayed; DB_B = `pnpm db:reset` from `supabase/schema`. `pnpm db:compare`:
   0 differences across types, columns, constraints, indexes, views,
   function bodies, triggers, RLS, policies and grants.
9. **Golden dataset:** told to DB_A and DB_B, byte-identical snapshots
   (117 584 bytes: installments, payments, allocations, balances, ledger, lots,
   monthly summaries, coverage, closures, confirmations, series, health,
   extras). The snapshot now also covers `monthly_series`, `agreement_health`
   and `extras_summary`, and its stable part is the CI lock.
10. **All tests:** lint and typecheck clean; unit 207/207; integration
    289/289; RLS 155/155; end to end 144 passed, 4 skipped by design; build
    green; invariants zero rows; preflight database checks green locally.
11. **Old migrations:** removed from the tree, archived in git under the tag
    `legacy-sql-0001-0054` (`git show legacy-sql-0001-0054:supabase/migrations/…`).
    Nothing in Supabase references files; nothing broke.
12. **Supabase migration history:** untouched. `supabase_migrations.schema_migrations`
    keeps its 56 rows for 0001–0054 and gained one for 0055 (the MCP records
    name + timestamp; it never reads the local folder, and the local files
    never had CLI-style timestamps, so there was nothing to repair, reset or
    squash). 0056 will add one more row when applied. The local ledger
    (`public.schema_migrations`) records forward files the schema includes
    with the checksum `schema`.
13. **Does production need anything?** Not any more. 0056 was reviewed line
    by line, dry-run on production inside a rolled-back transaction, then
    applied through the MCP on 2026-09-18 (`docs/DEPLOYMENT.md` §13h). Every
    financial table's md5 is identical before and after; invariants are zero
    rows; OWNER and CLIENT keep exactly their permissions; no view is writable
    by sessions; `app.schema_version()` answers `v1.3-2026-09-18`; the ledger
    ends in `0056_schema_consolidation`.
14. **Remaining risks:** (a) the local proof cannot see Supabase's default
    ACLs — run the preflight against production after every migration (the
    script needs the production `DATABASE_URL`, which lives only on Vercel;
    until it is run from there, the same checks were executed through the
    MCP); (b) production's function bodies differ from the schema only by the
    comment lines the MCP strips (two functions after normalising comment-only
    lines: a trailing `-- deleted in this transaction` and a comment before a
    blank line), so a byte-for-byte comparison must normalise comments and
    blank lines; (c) the retired expectation tables and enum
    values stay until someone decides to drop them; (d) the three extensions
    in `public` (citext, btree_gist, unaccent) stay there — moving them is a
    production change with no functional gain; (e) Supabase's linter will keep
    flagging the owner-evaluated CLIENT views and the RPCs callable by
    signed-in users, both intentional and documented.
