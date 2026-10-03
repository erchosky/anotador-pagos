# SQL rework changelog

Every difference between the database the legacy chain produces
(`supabase/migrations/0001`–`0051`, what production went through) and the
canonical V1 baseline (`supabase/baseline/`), with the reason, the risk and
the test that guards it. The same differences are what
`0052_converge_to_baseline` applies to a legacy database, so that after 0052
the two are the same database: `scripts/compare-database-schemas.ts` reports
**0 differences** between `pnpm db:reset:legacy` and `pnpm db:reset`, and
`scripts/golden-dataset.ts` produces a byte-identical financial snapshot on
both (and on the legacy chain at 0051, before any of this).

Method, in order: rebuild the legacy chain → inventory every object from the
catalogue (`scripts/schema-inventory.ts`) → find consumers of every object in
`src/`, `tests/`, `scripts/`, other functions, views, policies and triggers →
classify → measure the hot paths on a three-year dataset → design the
baseline → build it → compare → tell the same story to both → run the
application and every suite against the baseline.

## A · Removed objects (DEAD or OUT OF V1)

| Object | Before | After | Why | Evidence it was dead |
|---|---|---|---|---|
| `payment_proposals`, `client_payment_proposals`, `propose_payment`, `accept_payment_proposal`, `reject_payment_proposal`, `cancel_payment_proposal`, `app.proposal_identity` | dormant, revoked from sessions (0050) | gone | OUT OF V1 by product decision; the app has no route, action or query for them | 0 rows in production (`payment_proposals`, proposal audit events, proposal notifications, `PAYMENT_PROOF` tickets: all 0 on 2026-09-16); no consumer in `src/` or `scripts/`; only their own tests |
| `invitations`, `create_invitation`, `list_invitations`, `redeem_invitation`, `inspect_invitation` | dormant, revoked (0050) | gone | OUT OF V1: accounts are created from the server | 0 rows in production; no consumer outside their tests |
| `app.assert_month_open_at` | present | gone | superseded by `app.assert_month_open` | no caller anywhere (0 in `src`, `scripts`, functions, views, policies) |
| `app.confirmation_statement` (v1) | present | gone | superseded by `confirmation_statement_v2` | no caller; every request carries `statement_version = 'v2'` |
| `app.require_member` | present | gone | never called | 0 callers |
| `app.workspace_ids` | present | gone | never called; the policy set uses `owner_workspaces`/`member_workspaces` | 0 callers |
| `public.current_operational_mode` | present | gone | the app reads `operational_mode` directly | only a test called it (test updated) |
| indexes `reactions_subject`, `weekly_report_blocks_report`, `weekly_report_version_blocks_version` | present | gone | each is a prefix of, or equal to, a unique index on the same columns | catalogue |

Kept although the application does not read them: `payment_balances`,
`funding_lot_balances`, `client_shared_attachments` — the integration suites
use them as oracles; cost nothing; documented as *test read models*.

Kept, `LEGACY_REQUIRED`: `income_sources`, `income_expectations`,
`recurring_income_rules`, `record_income`, `income_by_source`,
`create_income_expectations` and the cron job that calls it — the ledger's
funding lots hang off income sources, the retired income UI (0038) left rows
behind in some installations, and a fresh V1 still seeds the system sources.

Risk: a backup taken before 0052 carries `invitations` and
`payment_proposals`. `pnpm restore` skips them when they hold no rows and
refuses the whole restore when they do (`retiredInBackup`,
`backup-tables.test.ts`); a legacy-format backup of a 3-year database was
restored onto the baseline with identical totals (2088 rows, invariants and
hashes verified).

## B · Modified objects

| Object | Before | After | Why | Risk | Test |
|---|---|---|---|---|---|
| 47 policies | `app.is_owner(workspace_id)` / `app.is_member(workspace_id)` evaluated per row | `workspace_id = any (app.owner_workspaces())` / `member_workspaces()` — the membership set once per statement, indexable | RLS performance without relaxing anything: same rows, same membership table | the array is computed by a `STABLE SECURITY DEFINER` function; a stale plan cannot leak because the array is re-evaluated per statement | `tests/rls/*` (154), `client-isolation.test.ts`, EXPLAIN: seq scan + per-row call → index scan |
| grants for `authenticated` | INSERT/UPDATE/DELETE on 40 tables (FOR ALL policies did the narrowing) | SELECT only on the 27 money/evidence/configuration tables; writes only where the app writes rows directly (profiles cols, accounts, categories, attachment versions, weekly reports, notifications `read_at`, comments cols, reactions, push subscriptions) | money moves only through the `SECURITY DEFINER` functions; a session can no longer bypass an invariant with a direct write | tests that proved trigger guards through direct writes now prove them through a privileged path and assert `permission denied` for sessions | all suites; preflight «critical grants» |
| extension functions in `public` | executable | executable (unchanged) | the revoke sweep now skips extension-owned functions (first draft broke `citext` operators) | — | `columns.test.ts` (username) |
| `plan_payment_allocation` | `app.period_allocated(bp.id)` per week (N+1) | one lateral aggregate per week, same expression | 14.6 → 3.5 ms on 159 weeks | none: outputs identical for 5 amounts × 3 years | `hot_before/after` cmp; golden |
| `coverage_summary` | `period_allocated` ×2 per week, `period_visible_to_client` per week, `payment_available` per payment | one aggregate per week, visibility inline, credit in one pass | 33.8 → 5.0 ms (OWNER), 43.9 → 4.9 ms (CLIENT) | none: identical JSON | golden; `coverage.test.ts` |
| `month_summary` | per-week function calls; `(paid_at at time zone tz)::date` per row | one CTE with a lateral aggregate; `paid_at` compared with the month's bounds as instants | 3.7 → 0.6 ms | boundary semantics identical (monotonic conversion) | 39 months × identical JSON; `closures.test.ts` |
| `client_billing_periods`, `client_monthly_summary` | `can_read_agreement` and `period_visible_to_client` per week | readability once per agreement (semi-join), visibility inline against the computed total | 32.5 → 2.8 ms | none: identical rows on 159 weeks | views md5 cmp; golden |
| the other 10 CLIENT views | `app.can_read_agreement(x)` per row | `x in (select … where app.can_read_agreement(…))` | `client_payments` 7.9 → 0.17 ms | none | 13 views md5 cmp before/after |
| foreign keys (33) | `ON DELETE NO ACTION` (default) | `ON DELETE RESTRICT` spelled out in the baseline; production left as is | explicit intent; NO ACTION and RESTRICT differ only in timing | none | the compare tool normalises the two |
| `currency` columns (8) | nullable column of a NOT NULL domain, no default | `not null default 'EUR'` | explicit; the domain already refused NULL | none for existing rows | inventory diff |
| covering FK indexes (20) | named `fk_<md5(constraint oid)>`, different in every database | named `<table>_<columns>_fk` | deterministic names; the compare tool can match them | rename only | catalogue |
| `payments` list month filter (app SQL) | `to_char(paid_at at time zone tz, 'YYYY-MM') = $2` | `paid_at >= start and < end` (instants) | sargable; 0.50 → 0.17 ms | none | `payments-month-filter.test.ts` (10 DST/year boundary instants × 10 months) |
| `schema_migrations` | created by the bootstrap, RLS from a later migration | created by the bootstrap with RLS on; not part of the baseline | the ledger belongs to the tool that writes it | — | bootstrap |

## C · Added objects

| Object | What | Why |
|---|---|---|
| `app.owner_workspaces()`, `app.member_workspaces()` | the caller's workspace ids as an array | the policy form above |
| `app.schema_version()` | `'v1.0-2026-09-16'` | one answer for a baseline database and a legacy one; checked by preflight and the health page |

## D · Deliberately not changed

- Enum values that only the dormant surface used (`notification_type.PAYMENT_PROPOSED`,
  `…_REJECTED`, `…_CANCELLED`, `upload_purpose.PAYMENT_PROOF`): removing an enum
  value rewrites every column of that type; there are no rows that use them
  and their presence costs nothing. Documented, accepted.
- `security_barrier` (owner-evaluated) CLIENT views rather than
  `security_invoker`: intentional design (SECURITY.md); the views filter by
  membership and `auth.uid()` inside and never expose an OWNER column.
- `NO ACTION` on production's foreign keys (see B).
- The three unused-by-the-app views kept as test oracles (see A).
- `payments` list: the three scalar helpers per row stayed in this pass
  (revisited in §F: four helpers after 0054, replaced by one aggregate per row).
- `create_income_expectations` and its cron job: left in this pass (dropped in §F).

## E · Strategy for production

Production (`fzijqtlsgtraeloinwzq`) keeps its history: `supabase/migrations/`
is the only path ever applied there, forward-only, through the Supabase MCP.
`0052_converge_to_baseline` is the next forward migration; after it the
production catalogue equals the baseline (proven locally by the same tool).
Nothing is repaired, reset, squashed or rewritten remotely.

Fresh installations and every test run used `supabase/baseline/` (`pnpm
db:reset`) until §F replaced it with `supabase/schema/`.

## F · 2026-09-18 · The consolidation: baseline + 0053 + 0054 → `supabase/schema`

**Before:** 54 legacy migrations (`supabase/migrations/0001`–`0054`, production's
history) plus 11 baseline files standing for 0001–0052, with 0053 and 0054
applied on top of both: 65 SQL files, two ways to build a database.
**After:** `supabase/schema/` — 11 files by domain, the final state of every
object (functions copied verbatim from the catalogue, so their bodies hash
the same) — plus two forward migrations, `0055_views_are_read_only` and
`0056_schema_consolidation`. 13 files. The legacy chain and the baseline are
archived under the git tag `legacy-sql-0001-0054`.

**Removed from the schema (and from production by 0056):**
`app.is_installment_start(date)` (0054's grid never reads it),
`public.create_income_expectations()` and its cron job (a no-op since 0038),
the index `attachment_versions_lookup` (the unique `(attachment_id,
version_number)` read backwards). Nothing else in the final catalogue was
dead: every other function is called by the application, a view, a policy, a
trigger, a cron job or another function (checked by catalogue and by grep).

**Kept on purpose, still unused by V1:** `income_expectations`,
`recurring_income_rules`, `finance_transactions.income_expectation_id`,
`record_income(p_expectation_id)`, the `expectation_status` and
`recurrence_frequency` enums and the `PAYMENT_PROPOS*` notification values.
They are data-bearing objects (empty in production) and dropping them is a
production DROP, which this consolidation does not do; a later migration may.

**Optimised (same figures, measured in docs/SQL_PERFORMANCE.md):**
`monthly_series` and `agreement_health` aggregate each installment once
instead of calling `app.period_allocated` three or four times per row; the
application's payments page, unallocated counts (home, health) and the
workbook export do the same for `app.payment_*`.

**Security:** 0055 (see DEPLOYMENT §13h): the seven views 0054 recreated were
writable by `authenticated` in production through Supabase's default ACLs;
revoked. The preflight and `tests/rls/permissions.test.ts` now refuse any
view sessions can write or anon can read. `job_runs_owner_read` evaluates
one membership check per statement. Every SECURITY DEFINER function still
pins `search_path = ''`; nothing is callable by anon or PUBLIC.

**Proof:** DB_A = the 54 legacy files + 0055 + 0056 replayed with psql;
DB_B = `pnpm db:reset` from `supabase/schema`. `pnpm db:compare` → **0
differences** (types, columns, constraints, indexes, views, function bodies,
triggers, RLS, policies, grants); `pnpm db:golden` on both → byte-identical
snapshots (117 584 bytes: periods, payments, allocations, balances, ledger,
lots, monthly summaries, coverage, closures, confirmations, series, health,
extras). Production's catalogue, fingerprinted read-only through the MCP
after 0055, differs from DB_B in exactly what 0056 changes (see DEPLOYMENT
§13h for the list) and in `ON DELETE NO ACTION` versus `RESTRICT` on the
foreign keys (§B, the compare tool normalises it; production is left as is).
