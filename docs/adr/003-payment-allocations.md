# ADR-003 — Payments allocate to periods; periods never point at payments

**Status:** accepted · 2026-08-26

## Context
A payment may cover several weeks and a week may be covered by several payments
(§39, §41). A `billing_periods.payment_id` column cannot express either.

## Decision
`payment_allocations (payment_id, billing_period_id, kind, amount_minor)` with
positive amounts, `kind ∈ {ALLOCATION, REVERSAL}`, and
`reverses_allocation_id` for reversals. Period status is derived from
`Σ ALLOCATION − Σ REVERSAL` (BR-34). Auto-allocation proposes oldest-outstanding
first and is always editable before confirmation. A payment may never be
over-allocated; a period may be over-covered only by explicit manual action.

## Consequences
All payment scenarios (full, partial, multi-week, credit remainder, refund,
void) are the same mechanism. Status is never stale because it is never stored
as truth — only cached inside the same transaction for indexing.
