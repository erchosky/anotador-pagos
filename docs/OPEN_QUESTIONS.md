# OPEN_QUESTIONS — contradictions found and how they were resolved

Every item below was a genuine conflict, ambiguity or risk in the master
specification. Resolutions are already reflected in the other documents.

| # | Conflict | Resolution | Where |
|---|---|---|---|
| 1 | §131 wants *username + password*, but Supabase Auth is email-based, and §131 also forbids a public `username → email` endpoint (enumeration) | Login uses **email + password**. `profiles.username` exists for display only. No resolution endpoint. | ADR-008, SECURITY §2 |
| 2 | §73 gives `accounts.opening_balance_minor`, §75 forbids a mutable balance as source of truth, §90–93 require expenses to consume *income lots* (an opening balance must be spendable) | No column. Opening balance is an `OPENING` ledger transaction that creates a funding lot with source *Saldo inicial / desconocido*. | ADR-002, BR-62 |
| 3 | §27/§28 allow `OVERPAID`, §41 forbids allocating more than the payment's remaining | Both hold: a **payment** can never be over-allocated; a **period** can be over-covered by explicit manual allocation. Auto-allocation never creates `OVERPAID`. | BR-42/44 |
| 4 | §47 forbids meaningless negative allocations, but refunds must reverse allocations | Allocations are always positive rows with `kind = ALLOCATION \| REVERSAL` and an explicit `reverses_allocation_id`. | ADR-009 |
| 5 | §44 makes a payment create a personal income, §106 warns against conflating figures | The mirror is a single linked row (`finance_transactions.payment_id`, unique while active) and analytics always names which of the four measures it shows. | BR-75, BR-90 |
| 6 | §76 lists `TRANSFER` as a transaction type while §95/§96 require per-account movement and source preservation | Header + entries (double-entry): one `TRANSFER` header with two balancing entries, plus lot lineage on the destination. | ADR-002 |
| 7 | §25 "no periods during a pause" is undefined for a week that partially overlaps a pause | A week overlapping a pause **at all** is not generated (no prorating in V1). Documented and tested. | BR-21 |
| 8 | §21 freezes the amount, §20 changes rates by date — which rate applies to a week? | The rate effective on the week's `starts_on`. | BR-14 |
| 9 | §63 asks for "View as CLIENT" that is not merely visual, without swapping sessions | The CLIENT projection is defined once as role-independent SQL views; preview renders CLIENT components against those views with writes blocked server-side. | PERMISSIONS §5 |
| 10 | §33/§34 want `pg_cron`, but Storage cleanup (§199) cannot be done from SQL | `pg_cron` for all pure-SQL jobs; one Vercel Cron route for Storage/export purging. Same idempotent functions either way. | AUTOMATIONS |
| 11 | §44 demands atomicity, but supabase-js cannot run multi-statement transactions | Critical operations are PostgreSQL functions called as RPCs — one transaction each. | ADR-011 |
| 12 | §171 lists tables but omits invitations, idempotency, exports, rate limits, ledger entries and funding lots | Added: `invitations`, `idempotency_keys`, `exports`, `rate_limit_counters`, `finance_entries`, `funding_lots`, `attachment_links`, `monthly_closure_events`. | DATA_MODEL |
| 13 | §17 EUR-only vs §73 per-account currency | Column kept for future FX, constrained to `'EUR'` in V1. | BR-01 |
| 14 | §37/§185 shared receipts must be stable, §124 allows replacing a shared file | `attachment_versions`; publications freeze a version id. | STORAGE_POLICY |
| 15 | §75 derived balances vs performance | View now; a materialized cache may be added behind the same name, with a test asserting cache = derived. | BR-61 |

## Environment risks (not spec conflicts)

| Risk | Impact | Mitigation |
|---|---|---|
| **Docker not installed** on this machine | `supabase start` (local stack) unavailable | Local Homebrew PostgreSQL 16 + bootstrap script for migrations/tests; cloud Supabase project for Auth/Storage. | 
| **Supabase project credentials not provided yet** | Auth, Storage and cloud deploy cannot be exercised until supplied | Everything else is built; `.env.example` + README document exactly what is needed; local PG covers schema, RPCs, RLS and integration tests meanwhile. |
| TypeScript 7 is very new | Possible ESLint/plugin friction | Pin to a known-good version if the chain breaks; documented in ADR-013. |
| Vercel Hobby cron limits | Storage cleanup frequency | Job designed to be daily and manually triggerable; nothing time-critical depends on it. |
| Web Push reliability on iOS | §70 asks for it "only if robust" | In-app notifications ship in V1; Web Push is behind a feature flag, added only if it works reliably as an installed PWA. |
