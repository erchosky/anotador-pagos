# ADR-004 — FIFO funding lots for expense traceability

**Status:** accepted · 2026-08-26

## Context
"Of this 75 € income, how much is left?" and "which income funded this 20 €
expense?" require linking outflows to inflows, surviving transfers between
accounts (§90–§96).

## Decision
Every inflow entry creates one `funding_lots` row (account, source, date,
amount, optional `parent_lot_id`). Every outflow entry must be **fully funded**
by `source_allocations` against lots of the same account. Default strategy is
FIFO by `lot_date`; the UI shows the resulting breakdown and allows a manual
split before saving. Transfers consume origin lots and create destination lots
inheriting `source_id`, `lot_date` and lineage.

Invariants: no lot consumed beyond its amount; `Σ allocations = |outflow|`;
allocations are positive rows and reversals are explicit. Concurrency is handled
by `SELECT … FOR UPDATE` over candidate lots inside the operation's transaction.

## Consequences
Expense funding is exact and auditable, transfers keep provenance, and
"disponible por fuente" is a simple aggregate. Cost: one extra row per inflow
and a few per outflow — negligible at this scale.
