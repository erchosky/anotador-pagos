# ADR-005 — Versioned rates, frozen period amounts

**Status:** accepted · 2026-08-26

## Context
The fee is weekly (75 €/week, §15) and will change over time; historical weeks
must never be recalculated (§20, §21).

## Decision
`agreement_rates` rows with half-open validity ranges and a GiST exclusion
constraint preventing overlap. The rate effective on a period's `starts_on`
determines `billing_periods.amount_due_minor`, which is copied at creation and
frozen, with `rate_id` kept for traceability. Changing a rate closes the current
row and inserts a new one; no destructive update.

## Consequences
Rate history is auditable, past invoicing is stable, and future changes are a
two-row operation. A week with no covering rate is not generated and raises a
visible warning rather than guessing an amount.
