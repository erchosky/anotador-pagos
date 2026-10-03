# SQL performance · 2026-09-18 · the consolidation (0056)

Measured on 2026-09-18 on the same machine (PostgreSQL 16, local socket), on a ten-year dataset written by `scripts/golden-dataset.ts --years 10` (527 installments, 550 payments, 620 allocations), `explain (analyze, buffers)` as the OWNER, execution time of one run after a warm-up; both versions return the same rows (`except` in both directions empty, `jsonb` equality `true`, same counts). *Before* is the catalogue at 0054 and the application at `ddb364e`; *after* is `supabase/schema` (= 0056) and the application at this commit.

| Query / flow | Before | After | Difference | What changed |
|---|---:|---:|---:|---|
| `monthly_series` (127 months) | 6.66 ms | 1.40 ms | -79% | one aggregate per installment instead of three `app.period_allocated` calls per row |
| `agreement_health` | 8.11 ms | 1.46 ms | -82% | one aggregate per installment instead of four calls per row |
| payments page (26 rows) | 6.27 ms (+4.8 ms planning) | 0.94 ms (+0.7 ms planning) | -85% | two lateral aggregates per payment instead of four `app.payment_*` calls per row |
| «sin asignar» filter, count over 550 payments | 37.6 ms | 5.3 ms | -86% | `app.payment_available` inlined as the same expression; also used by the home page and `/salud` counts |

Nothing else was rewritten: the remaining per-row helpers (`app.period_allocated` in `run_notification_jobs`, `settle_history`, `month_close_checklist`) run once a day or once a month over one month of rows, and a rewrite would not be worth its risk. The bodies are the same expression the helpers use (`sum(case when kind = 'ALLOCATION' then amount_minor else -amount_minor end)` over live payments), which is why the figures match to the cent; `supabase/schema/golden.lock.json` now includes `monthly_series`, `agreement_health` and `extras_summary`, so CI keeps them that way.

# SQL performance · legacy chain vs canonical baseline

Measured on 2026-09-17 on the same machine (PostgreSQL 16, local socket), on the same three-year dataset written by `scripts/golden-dataset.ts --years 3` (159 weeks, 165 payments, 177 allocations, 221 finance transactions, 233 entries, 274 audit events), each statement run 8 times inside one transaction as the role named, median of the last 7, `psql \timing`. *Legacy* is the chain at 0051; *Baseline / 0052* is the canonical schema (identical to the chain after 0052). Nothing here is extrapolated.

| Query / flow | Legacy (0051) | Baseline / 0052 | Difference |
|---|---:|---:|---:|
| plan_payment_allocation (159 weeks) | 14.62 ms | 3.50 ms | -76% |
| coverage_summary (OWNER) | 33.77 ms | 5.03 ms | -85% |
| coverage_summary (CLIENT) | 43.90 ms | 4.90 ms | -89% |
| month_summary (one month) | 3.65 ms | 0.63 ms | -83% |
| billing_period_balances (159 weeks) | 1.35 ms | 1.23 ms | -9% |
| client_billing_periods (CLIENT) | 32.52 ms | 2.78 ms | -91% |
| client_monthly_summary (CLIENT) | 32.74 ms | 2.79 ms | -91% |
| client_payments (CLIENT) | 7.92 ms | 0.17 ms | -98% |
| client_payment_history (CLIENT) | 7.39 ms | 0.20 ms | -97% |
| client_weekly_publications (CLIENT) | 0.45 ms | 0.48 ms | +7% |
| payments page (26 rows, 3 scalar helpers) | 1.26 ms | 1.79 ms | +42% |
| payments month filter · to_char | 0.50 ms | 0.17 ms | -66% |
| payments month filter · range | 0.11 ms | 0.13 ms | +18% |
| audit_events · all rows via RLS (OWNER) | 0.63 ms | 0.11 ms | -83% |
| payment_allocations · all rows via RLS (OWNER) | 0.46 ms | 0.11 ms | -76% |
| weeks ⋈ allocations ⋈ payments via RLS (OWNER) | 1.47 ms | 0.29 ms | -80% |
| entries ⋈ transactions ⋈ accounts via RLS (OWNER) | 1.72 ms | 0.94 ms | -45% |
| audit lookup by entity | 0.13 ms | 0.18 ms | +38% |

Rows under ~2 ms (the payments page, the month range filter, the audit lookup,
`client_weekly_publications`) move within measurement noise; they are listed
so nothing is hidden, not as improvements.

## What changed and why it is faster

- **Per-row function calls became one aggregate per row.** `app.period_allocated(bp.id)`
  was called once, twice or three times per week inside loops and views; each
  call is a separate plan. The lateral aggregate uses the same expression and
  the same index (`payment_allocations_period`) once per week.
- **Readability once per agreement.** The CLIENT views decided
  `app.can_read_agreement(agreement_id)` per row (three membership lookups per
  row). The semi-join evaluates it per agreement (one or two rows) and hashes.
- **Visibility inline.** `app.period_visible_to_client(bp.id)` joined three
  tables and aggregated allocations per week; the rule is now written against
  the total the view already computed.
- **RLS predicate once per statement.** `app.is_owner(workspace_id)` per row
  became `workspace_id = any (app.owner_workspaces())`: the planner evaluates
  the stable function once and uses the `workspace_id` index (`audit_events`:
  seq scan + 274 calls → index-only scan).
- **Sargable month filter.** `to_char(paid_at at time zone tz, 'YYYY-MM') = $m`
  formats every row; `paid_at >= start and < end` (bounds converted once) uses
  the index. Same rows at every DST and year boundary (`payments-month-filter.test.ts`).

## EXPLAIN, before and after (audit trail as the OWNER, 274 rows)

```
before:  Aggregate → Seq Scan on audit_events  Filter: app.is_owner(workspace_id)   Execution Time: 1.5–2.4 ms
after:   Aggregate → Index Only Scan using audit_events_recent                      Execution Time: 0.10–0.15 ms
```

## Application round trips (2026-09-16, dev server, median of 9)

`/cliente/semanas/[id]`: the four reads that only depend on the week now run
in parallel (`Promise.all`): sequential depth 6 → 2 transactions; DB wall
span 29 → 24 ms locally; TTFB 33 → 36 ms (noise on localhost — the saving is
one network round trip per removed level on Vercel ↔ Supabase). Statement
count unchanged (19). Route-level numbers for the rest of the app are in
`docs/FIX_PACK_2026-09-13.md` §6 and were not re-measured for this rework:
the schema changes above do not alter what the pages ask for, only how the
database answers.

